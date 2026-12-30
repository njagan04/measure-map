"""
What relies on a relationship. Formulas and visuals almost never name a key
column, so lineage alone calls it unused; this finds the visuals and measures
that combine tables through the join.

The result is "may be affected", not certain: when several paths connect two
tables, Power BI picks one and the file doesn't say which.
"""

from __future__ import annotations

from collections import defaultdict

from app.engine.graph_store import GraphStore
from app.models.graph import EdgeType, Node, NodeType


def _relationships(store: GraphStore) -> list[Node]:
    return [n for n in store.all_nodes() if n.type == NodeType.RELATIONSHIP]


def _tables(store: GraphStore, rel: Node) -> tuple[str, str]:
    """(many side, one side); columns the model doesn't list give ''."""
    ends = (store.get_node(rel.properties["from_column_id"]), store.get_node(rel.properties["to_column_id"]))
    return tuple((n.parent_id or "") if n else "" for n in ends)  # type: ignore[return-value]


def touching(store: GraphStore, node_id: str) -> list[Node]:
    """Relationships that use this column, or any column of this table."""
    node = store.get_node(node_id)
    if node is None or node.type not in (NodeType.COLUMN, NodeType.TABLE):
        return []
    return [
        r
        for r in _relationships(store)
        if node_id in (r.properties["from_column_id"], r.properties["to_column_id"]) or node_id in _tables(store, r)
    ]


def describe(rel: Node) -> str:
    return rel.name + ("" if rel.properties.get("is_active", True) else " (inactive)")


def _directions(store: GraphStore, rel: Node) -> list[tuple[str, str]]:
    """The ways filters flow through a relationship, as (from table, to table)."""
    many, one = _tables(store, rel)
    if not many or not one or not rel.properties.get("is_active", True):
        return []
    return [(one, many), (many, one)] if rel.properties.get("cross_filter_direction") == "both" else [(one, many)]


def _reach(start: str, steps: dict[str, set[str]]) -> set[str]:
    seen, todo = {start}, [start]
    while todo:
        for nxt in steps[todo.pop()] - seen:
            seen.add(nxt)
            todo.append(nxt)
    return seen


def _data_tables(store: GraphStore, node: Node, seen: set[str]) -> set[str]:
    """Tables a field reads: a column's own table, or everything a measure's formula names."""
    if node.id in seen:
        return set()
    seen.add(node.id)
    if node.type == NodeType.TABLE:
        return {node.id}
    if node.type == NodeType.COLUMN:
        return {node.parent_id} if node.parent_id else set()
    out: set[str] = set()
    for edge in store.outgoing(node.id):
        if edge.type in (EdgeType.DEPENDS_ON, EdgeType.DERIVED_FROM) and (dep := store.get_node(edge.target_id)):
            out |= _data_tables(store, dep, seen)
    return out


def relying_on(store: GraphStore, rels: list[Node]) -> list[Node]:
    """Visuals that filter or group one side of a join by the other, and
    measures whose own formula reads both sides, with the visuals showing them."""
    spans: list[tuple[set[str], set[str]]] = []
    every = _relationships(store)
    for rel in rels:
        forward: dict[str, set[str]] = defaultdict(set)
        back: dict[str, set[str]] = defaultdict(set)
        for other in every:
            if other.id != rel.id:
                for a, b in _directions(store, other):
                    forward[a].add(b)
                    back[b].add(a)
        spans += [(_reach(a, back), _reach(b, forward)) for a, b in _directions(store, rel)]
    if not spans:
        return []

    def crosses(slicers: set[str], data: set[str]) -> bool:
        return any(s != d for before, after in spans for s in slicers & before for d in data & after)

    hit: dict[str, Node] = {}
    nodes = store.all_nodes()
    for n in nodes:
        if n.type == NodeType.MEASURE:
            tables = _data_tables(store, n, set())
            if crosses(tables, tables):
                hit[n.id] = n
    for v in nodes:
        if v.type != NodeType.VISUAL:
            continue
        slicers: set[str] = set()
        data: set[str] = set()
        for edge in store.outgoing(v.id):
            field = store.get_node(edge.target_id)
            if field is None or edge.type not in (EdgeType.USES, EdgeType.FILTERED_BY):
                continue
            tables = _data_tables(store, field, set())
            if field.type == NodeType.COLUMN:
                slicers |= tables
            if field.type != NodeType.COLUMN or edge.type == EdgeType.USES:
                data |= tables
            if field.id in hit:
                hit[v.id] = v
        if crosses(slicers, data):
            hit[v.id] = v
    return list(hit.values())
