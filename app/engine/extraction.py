"""Builds the lineage graph from a Power BI file that has been read."""

from __future__ import annotations

from app.connectors.model_file import LoadedModel
from app.engine import normalization as norm
from app.engine.graph_store import GraphStore
from app.models.graph import Edge, EdgeType, Node, NodeType

REPORT_ID = "REPORT::"  # prefixed: a table may be called "report"


def build_graph(model: LoadedModel) -> GraphStore:
    store = GraphStore()
    store.add_node(Node(id=REPORT_ID, type=NodeType.REPORT, name=model.name))
    for page in model.pages:
        store.add_node(Node(id=page.id, type=NodeType.PAGE, name=page.name, parent_id=REPORT_ID))
        store.add_edge(Edge(source_id=page.id, target_id=REPORT_ID, type=EdgeType.CONTAINED_IN))
        for v in page.visuals:
            store.add_node(
                Node(
                    id=v.id,
                    type=NodeType.VISUAL,
                    name=v.title,
                    parent_id=page.id,
                    properties={"visual_type": v.visual_type, "page_id": page.id, "page_name": page.name},
                )
            )
            store.add_edge(Edge(source_id=v.id, target_id=page.id, type=EdgeType.CONTAINED_IN))
            uses = {f.label() for f in v.measures + v.group_by + v.also_uses}
            filters = {f.label() for f in v.filters + page.filters + model.report_filters} - uses
            for kind, ids in ((EdgeType.USES, uses), (EdgeType.FILTERED_BY, filters)):
                store.add_edges([Edge(source_id=v.id, target_id=i, type=kind) for i in sorted(ids)])
    for table in model.tables:
        nodes, edges = norm.normalize_table(table)
        store.add_nodes(nodes)
        store.add_edges(edges)
        for column in model.columns.get(table.id, []):
            node, edges = norm.normalize_column(column)
            store.add_node(node)
            store.add_edges(edges)
    for measure in model.measures:
        node, edges = norm.normalize_measure(measure)
        store.add_node(node)
        store.add_edges(edges)
    for rel in model.relationships:
        node, edges = norm.normalize_relationship(rel)
        store.add_node(node)
        store.add_edges(edges)
    return store
