"""What a relationship key really affects, and paths in a file that must not be followed."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.connectors.model_file import _pbix_row_counts
from app.connectors.pbip import PbipProject
from app.engine.graph_store import GraphStore
from app.engine.impact import analyze_impact
from app.engine.values import parse_number
from app.models.graph import Edge, EdgeType, Node, NodeType
from app.models.reconciliation import RiskLevel

PBIP = Path(__file__).resolve().parent.parent / "fixtures" / "sample_pbip"


@pytest.mark.parametrize("raw", ["GBP", "usd", "\u00a3", "$", "DR", "+", "-", "()"])
def test_a_cell_with_only_a_currency_or_sign_is_not_a_number(raw):
    assert parse_number(raw) is None


def test_row_counts_come_from_the_model_metadata():
    import pandas as pd

    db = SimpleNamespace(query=lambda sql: pd.DataFrame({"name": ["Sales", "H$Sales"], "n": [1200, 5]}))
    px = SimpleNamespace(_metadata=SimpleNamespace(source=SimpleNamespace(_db=db)))
    assert _pbix_row_counts(px, {"Sales"}) == {"Sales": 1200}
    assert _pbix_row_counts(SimpleNamespace(), {"Sales"}) == {}


# ---------------------------------------------------- relationship impact
def _model(*rels, visuals=(), measures=()) -> GraphStore:
    """rels: (many column, one column, options); visuals / measures: name -> fields read."""
    g = GraphStore()

    def column(cid):
        table = cid.split("[")[0]
        g.add_node(Node(id=table, type=NodeType.TABLE, name=table))
        g.add_node(Node(id=cid, type=NodeType.COLUMN, name=cid, parent_id=table))
        g.add_edge(Edge(source_id=cid, target_id=table, type=EdgeType.BELONGS_TO))

    for i, (many, one, *opt) in enumerate(rels):
        column(many)
        column(one)
        g.add_node(
            Node(
                id=f"R{i}",
                type=NodeType.RELATIONSHIP,
                name=f"{many} -> {one}",
                properties={
                    "from_column_id": many,
                    "to_column_id": one,
                    "is_active": True,
                    "cross_filter_direction": "single",
                    **(opt[0] if opt else {}),
                },
            )
        )
    for kind, edge, items in (
        (NodeType.MEASURE, EdgeType.DERIVED_FROM, measures),
        (NodeType.VISUAL, EdgeType.USES, visuals),
    ):
        for name, fields in dict(items).items():
            g.add_node(Node(id=name, type=kind, name=name))
            for f in fields:
                if not f.startswith("["):
                    column(f)
                g.add_edge(Edge(source_id=name, target_id=f, type=edge))
    return g


def _maybe(g, target):
    return {n.id for n in analyze_impact(g, target).maybe_affected}


def test_a_relationship_key_is_not_low_risk_and_names_who_relies_on_it():
    g = _model(
        ("Sales[ProductKey]", "Product[ProductKey]"),
        ("Sales[DateKey]", "Calendar[DateKey]"),
        measures={"[Total]": ["Sales[Amount]"]},
        visuals={
            "by category": ["Product[Category]", "[Total]"],
            "by year": ["Calendar[Year]", "[Total]"],
            "card": ["[Total]"],
            "category list": ["Product[Category]"],
        },
    )
    for key in ("Sales[ProductKey]", "Product[ProductKey]"):
        impact = analyze_impact(g, key)
        assert _maybe(g, key) == {"by category"} and impact.risk == RiskLevel.MEDIUM
        assert impact.joins == ["Sales[ProductKey] -> Product[ProductKey]"] and "may be affected" in impact.explanation
        assert impact.affected == []  # nothing names it directly: still said separately
    assert analyze_impact(g, "Product[Category]").joins == []


def test_joins_are_followed_through_tables_in_between_and_in_filter_direction():
    g = _model(
        ("Sales[P]", "Product[P]"),
        ("Product[C]", "Category[C]"),
        ("Returns[P]", "Product[P]"),
        visuals={
            "sales by group": ["Category[Group]", "Sales[Amount]"],
            "sales and returns": ["Sales[Amount]", "Returns[Qty]"],
        },
    )
    assert _maybe(g, "Product[C]") == {"sales by group"}
    assert _maybe(g, "Sales[P]") == {"sales by group"}  # single direction: Sales doesn't filter Returns
    both = _model(
        ("Sales[P]", "Product[P]", {"cross_filter_direction": "both"}),
        ("Returns[P]", "Product[P]"),
        visuals={"sales and returns": ["Sales[Amount]", "Returns[Qty]"]},
    )
    assert _maybe(both, "Sales[P]") == {"sales and returns"}


def test_a_measure_reading_both_tables_and_an_unused_or_inactive_join():
    g = _model(
        ("Sales[P]", "Product[P]"),
        measures={"[Margin]": ["Sales[Qty]", "Product[Cost]"]},
        visuals={"card": ["[Margin]"]},
    )
    assert _maybe(g, "Sales[P]") == {"[Margin]", "card"}
    assert _maybe(g, "Product") >= set() and analyze_impact(g, "Product").joins
    off = _model(
        ("Sales[Ship]", "Calendar[Date]", {"is_active": False}), visuals={"v": ["Calendar[Year]", "Sales[Amount]"]}
    )
    impact = analyze_impact(off, "Sales[Ship]")
    assert impact.maybe_affected == [] and impact.risk == RiskLevel.MEDIUM and impact.joins[0].endswith("(inactive)")


# ------------------------------------------------ paths nobody should follow
NETWORK = [r"\\server\share\p", "//server/share/p", r"\\?\UNC\server\share"]


@pytest.fixture()
def looked_at(monkeypatch):
    """Every path the file system is asked about."""
    seen: list[str] = []
    for name in ("exists", "is_dir", "is_file", "iterdir", "resolve", "stat"):

        def spy(self, *args, _real=getattr(Path, name), **kwargs):  # noqa: B008
            seen.append(str(self))
            return _real(self, *args, **kwargs)

        monkeypatch.setattr(Path, name, spy)
    return seen


@pytest.mark.parametrize("path", NETWORK)
def test_network_paths_are_never_looked_at(tmp_path, looked_at, path):
    project = tmp_path / "project"
    shutil.copytree(PBIP, project)
    (project / "Stock.Report" / "definition.pbir").write_text(
        json.dumps({"datasetReference": {"byPath": {"path": path}}}), encoding="utf-8"
    )
    reader = PbipProject(project)
    report = reader.report_dirs[0]
    assert reader.model_for_report(report) == reader.model_dirs[0]  # falls back to the model next to it
    with pytest.raises(ValueError):
        reader.visuals(report, path)
    with pytest.raises(ValueError):
        reader.visuals(report, "../pages/overview")
    assert not [p for p in looked_at if "server" in p]
