"""The lineage of one object: everything it is built from, and everything that uses it."""

from __future__ import annotations

from typing import Any

from app.engine.graph_store import GraphStore
from app.engine.impact import analyze_impact
from app.models.graph import DATA_FLOW_EDGES, Edge, EdgeType, NodeType


def _auto_dates(graph: GraphStore) -> set[str]:
    """Power BI's hidden date tables, one per date column: noise in a lineage."""
    auto = {n.id for n in graph.all_nodes() if n.type == NodeType.TABLE and n.properties.get("kind") == "auto_date"}
    return auto | {n.id for n in graph.all_nodes() if n.parent_id in auto}


def _walk(graph: GraphStore, starts: list[str], up: bool, hidden: set[str], edges: dict[tuple, Edge]) -> set[str]:
    seen, todo = set(starts), list(starts)
    while todo:
        node_id = todo.pop()
        for e in graph.outgoing(node_id) if up else graph.incoming(node_id):
            other = e.target_id if up else e.source_id
            if e.type not in DATA_FLOW_EDGES or other in hidden:
                continue
            edges[(e.source_id, e.target_id)] = e
            if other not in seen:
                seen.add(other)
                todo.append(other)
    return seen


def trace(graph: GraphStore, node_id: str) -> dict[str, Any]:
    root = graph.get_node(node_id)
    if root is None:
        raise ValueError(f"'{node_id}' is not in this file.")
    hidden = _auto_dates(graph) - {node_id}
    edges: dict[tuple, Edge] = {}
    contained = [e.source_id for e in graph.incoming(node_id) if e.type == EdgeType.CONTAINED_IN]
    if root.type == NodeType.PAGE:  # a page is its visuals, with everything they show
        starts, up, down = contained, _walk(graph, contained, True, hidden, edges), set()
    else:
        starts = [node_id]
        up = _walk(graph, starts, True, hidden, edges)
        # changing a table also touches the measures and calculated columns stored in it
        stored = contained if root.type == NodeType.TABLE else []
        for child in stored:
            edges[(child, node_id)] = Edge(source_id=child, target_id=node_id, type=EdgeType.CONTAINED_IN)
        down = _walk(graph, starts + stored, False, hidden, edges)

    def out(i: str) -> dict[str, Any]:
        n = graph.get_node(i)
        side = "root" if i in starts else "up" if i in up else "down"
        if n is None:  # used in the report, but renamed or removed in the model
            return {"id": i, "name": i, "type": "MISSING", "where": "not in the model", "side": side}
        where = n.properties.get("page_name") or (n.parent_id if n.type != NodeType.PAGE else None)
        return {"id": n.id, "name": n.name, "type": n.type.value, "where": where, "side": side}

    result = {
        "id": root.id,
        "name": root.name,
        "type": root.type.value,
        "nodes": [out(i) for i in sorted(up | down)],
        "edges": [
            # drawn in the direction the data flows: from the source to what uses it
            {"from": e.target_id, "to": e.source_id, "filter": e.type == EdgeType.FILTERED_BY}
            for e in edges.values()
        ],
        "impact": None,
    }
    if root.type in (NodeType.MEASURE, NodeType.COLUMN, NodeType.TABLE):
        impact = analyze_impact(graph, node_id)
        result["impact"] = {
            "risk": impact.risk.value,
            "joins": impact.joins,
            "maybe": [out(n.id) for n in impact.maybe_affected],
        }
    return result
