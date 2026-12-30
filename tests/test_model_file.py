"""Power BI file connector: relationships in one canonical shape, report
filters read with their selections, and visual data computed from stored
tables by following the model's relationships."""

from __future__ import annotations

from app.connectors.base import make_relationship
from app.connectors.pbip import (
    page_boxes,
    parse_tmdl_relationships,
    parse_visual_json,
)


# ------------------------------------------------------------ relationships
def test_relationships_are_normalised_whatever_the_source():
    r = make_relationship(
        "R", "m", "Dim", "Key", "Fact", "Key", cardinality="1:M", cross_filter="Both", is_active="false"
    )
    assert (r.from_table_id, r.to_table_id, r.cardinality, r.cross_filter_direction, r.is_active) == (
        "Fact",
        "Dim",
        "many-to-one",
        "both",
        False,
    )
    assert make_relationship("R", "m", "A", "k", "B", "k", cardinality="M:M").cardinality == "many-to-many"
    assert make_relationship("R", "m", "A", "k", "B", "k", is_active=0).is_active is False
    assert (
        make_relationship("R", "m", "A", "k", "B", "k", from_cardinality="one", to_cardinality="one").cardinality
        == "one-to-one"
    )


class _FakeMetadataDB:
    """Stands in for pbixray's SQLite metadata: the Relationship table joined
    to Table/Column, as _pbix_relationships queries it."""

    def __init__(self, rows):
        self.rows = rows

    def query(self, sql):
        import pandas as pd

        if sql.startswith("PRAGMA"):
            return pd.DataFrame(
                {
                    "name": [
                        "ID",
                        "FromTableID",
                        "FromColumnID",
                        "ToTableID",
                        "ToColumnID",
                        "FromCardinality",
                        "ToCardinality",
                    ]
                }
            )
        return pd.DataFrame(self.rows, columns=["ft", "fcol", "tt", "tcol", "active", "fcard", "tcard", "cross"])


def test_pbix_relationships_keep_calculated_tables_and_skip_auto_dates():
    """pbixray's view drops relationships to calculated tables (SystemFlags 2)
    and names calculated-table columns by ExplicitName only; reading the
    metadata directly must keep them — but not the hidden auto date tables."""
    from types import SimpleNamespace

    from app.connectors.model_file import _pbix_relationships

    db = _FakeMetadataDB(
        [
            ("Sales", "date_month", "Calendar", "Date", 1, 2, 1, 1),  # calculated DAX calendar
            ("Sales", "region", "Region", "region", 1, 2, 1, 1),
            ("Toggle", "Value", "Parameter", "Parameter Order", 1, 1, 1, 2),  # field parameter, both ways
            ("Sales", "Owner", "Flash", "display_name", 0, 2, 2, 2),  # inactive many-to-many
            ("Sales", "order_date", "LocalDateTable_1234", "Date", 1, 2, 1, 1),  # auto date: hidden
            ("Sales", None, "Region", "region", 1, 2, 1, 1),  # dangling column
        ]
    )
    px = SimpleNamespace(_metadata=SimpleNamespace(source=SimpleNamespace(_db=db)))
    warnings: list[str] = []
    rels = _pbix_relationships(px, warnings)
    got = [(r.from_column_id, r.to_column_id, r.cardinality, r.cross_filter_direction, r.is_active) for r in rels]
    assert got == [
        ("Sales[date_month]", "Calendar[Date]", "many-to-one", "single", True),
        ("Sales[region]", "Region[region]", "many-to-one", "single", True),
        ("Toggle[Value]", "Parameter[Parameter Order]", "one-to-one", "both", True),
        ("Sales[Owner]", "Flash[display_name]", "many-to-many", "both", False),
    ]
    assert [r.id for r in rels] == ["REL001", "REL002", "REL003", "REL004"]
    assert warnings == ["1 relationship(s) point at a table or column that no longer exists — skipped."]


def test_tmdl_relationship_reads_active_flag_and_cardinality():
    rels = parse_tmdl_relationships(
        "relationship abc\n\tisActive: false\n\tfromCardinality: one\n\ttoCardinality: many\n"
        "\tcrossFilteringBehavior: bothDirections\n\tfromColumn: Dim.Key\n\ttoColumn: 'Fact Sales'.Key\n"
    )
    r = rels[0].to_relationship("m")
    assert (r.from_table_id, r.to_table_id, r.is_active, r.cross_filter_direction, r.cardinality) == (
        "Fact Sales",
        "Dim",
        False,
        "both",
        "many-to-one",
    )


# ------------------------------------------------------------------ filters
def test_a_visual_uses_what_its_title_colours_and_parameters_name():
    def field(kind, prop):
        return {kind: {"Expression": {"SourceRef": {"Entity": "Sales"}}, "Property": prop}}

    visual = parse_visual_json(
        "v1",
        {
            "visual": {
                "visualType": "lineChart",
                "query": {
                    "queryState": {
                        "Y": {
                            "projections": [{"field": field("Measure", "Total")}],
                            "fieldParameters": [{"parameterExpr": field("Column", "Pick a KPI")}],
                        }
                    }
                },
                "objects": {
                    "dataPoint": [
                        {
                            "properties": {"fill": {"expr": field("Measure", "Colour")}},
                            "selector": {"data": [{"scopeId": field("Column", "Left over")}]},
                        }
                    ]
                },
                "visualContainerObjects": {"title": [{"properties": {"text": {"expr": field("Measure", "Title")}}}]},
            }
        },
    )
    assert [f.property for f in visual.measures] == ["Total"]
    assert {f.property for f in visual.also_uses} == {"Pick a KPI", "Colour", "Title"}


def test_a_visual_is_placed_inside_its_group_and_a_group_loop_ends():
    boxes = page_boxes(
        {
            "chart": ({"x": 10, "y": 5, "z": 2, "width": 100, "height": 50}, "inner"),
            "inner": ({"x": 20, "y": 20, "z": 1}, "outer"),
            "outer": ({"x": 300, "y": 100, "z": 0}, None),
            "loop": ({"x": 1, "y": 1, "z": 9}, "loop"),
        }
    )
    assert boxes["chart"] == [330, 125, 100, 50]
    assert boxes["loop"][:2] == [1, 1]
    assert list(boxes) == ["outer", "inner", "chart", "loop"]  # back to front
