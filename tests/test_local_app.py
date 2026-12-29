"""The local app: Power BI files opened where they are (and never deleted),
and what a relationship key really affects."""

from __future__ import annotations

import json
import shutil
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.connectors.base import CapabilityError
from app.connectors.model_file import _pbix_row_counts, load_model_file
from app.connectors.pbip import PbipProject
from app.connectors.registry import ConnectionRecord
from app.engine.graph_store import GraphStore
from app.engine.impact import analyze_impact
from app.engine.values import parse_number
from app.errors import NotFoundError
from app.main import app
from app.models.dataset import Dataset, DatasetSpec
from app.models.graph import Edge, EdgeType, Node, NodeType
from app.models.reconciliation import RiskLevel
from app.services import recon_service

PBIP = Path(__file__).resolve().parent.parent / "fixtures" / "sample_pbip"
BIM = {
    "model": {
        "tables": [
            {
                "name": "Sales",
                "columns": [{"name": "Amount", "dataType": "double"}],
                "measures": [{"name": "Total", "expression": "SUM(Sales[Amount])"}],
            }
        ]
    }
}


@pytest.fixture()
def original(tmp_path):
    folder = tmp_path / "My reports"
    folder.mkdir()
    path = folder / "Sales.bim"
    path.write_text(json.dumps(BIM), encoding="utf-8")
    return path


def test_a_file_opened_in_place_is_never_copied_or_deleted(client, isolated_store, original):
    store, before = isolated_store, original.read_bytes()
    opened = client.post("/model-files/open", json={"path": str(original)})
    assert opened.status_code == 200, opened.text
    cid, fid = opened.json()["connection_id"], opened.json()["file_id"]
    assert not any(store.upload_dir.iterdir())
    assert store.resolve_file(fid) == ("Sales.bim", original)

    assert client.delete(f"/model-files/{cid}").status_code == 200  # the dashboard is removed
    assert original.read_bytes() == before and fid not in store.files
    assert [p.name for p in original.parent.iterdir()] == ["Sales.bim"]


def test_a_failed_read_leaves_the_original(client, isolated_store, original):
    original.write_text("not a model", encoding="utf-8")
    assert client.post("/model-files/open", json={"path": str(original)}).status_code == 400
    assert original.read_text(encoding="utf-8") == "not a model" and not isolated_store.files.values()


def test_deleting_a_dashboard_removes_what_was_made_from_it(isolated_store):
    store = isolated_store
    for cid in ("CONN0001", "CONN0002"):
        store.connection_records[cid] = ConnectionRecord(id=cid, name=cid, platform="pbix", workspace_id="file")
        store.datasets[f"DS-{cid}"] = Dataset(
            dataset_id=f"DS-{cid}",
            name=cid,
            source=DatasetSpec(kind="model_table", connection_id=cid, table="T"),
            columns=[],
            rows=[],
        )
        store.datasets[f"COPY-{cid}"] = Dataset(
            dataset_id=f"COPY-{cid}",
            name=cid,
            source=DatasetSpec(kind="dataset", dataset_id=f"DS-{cid}"),
            columns=[],
            rows=[],
        )
    recon_service.delete_connection(store, "CONN0001")
    assert {d.dataset_id for d in store.datasets.values()} == {"DS-CONN0002", "COPY-CONN0002"}
    assert "CONN0001" not in store.connection_records and "CONN0002" in store.connection_records


def test_a_moved_file_keeps_its_dashboard_and_says_what_happened(client, isolated_store, original):
    res = client.post("/model-files/open", json={"path": f'"{original}"'}).json()  # as Windows' "Copy as path" gives it
    original.rename(original.with_name("Renamed.bim"))
    assert client.get(f"/connections/{res['connection_id']}/overview").status_code == 200
    with pytest.raises(CapabilityError, match="any more"):
        isolated_store.resolve_file(res["file_id"])


def test_only_model_files_that_exist_can_be_opened(client, tmp_path):
    (tmp_path / "secret.txt").write_text("x")
    (tmp_path / "project.zip").write_bytes(b"PK")
    for path in (tmp_path / "secret.txt", tmp_path / "project.zip", tmp_path / "missing.pbix", "relative.pbix"):
        assert client.post("/model-files/open", json={"path": str(path)}).status_code == 400


def test_nothing_answers_unless_it_is_this_computer(original):
    def status(host="localhost", caller="127.0.0.1"):
        c = TestClient(app, base_url=f"http://{host}", client=(caller, 5000))
        return {
            c.get("/connections").status_code,
            c.get("/stats").status_code,
            c.post("/model-files/open", json={"path": str(original)}).status_code,
        }

    assert status(caller="192.168.1.20") == {403}
    assert status(host="evil.example") == {403}
    assert status() == {200}


def test_other_websites_and_network_paths_are_refused(client, original, monkeypatch):
    body = {"path": str(original)}
    for origin in ("https://evil.example", "http://localhost.evil.example", "null"):
        assert client.post("/model-files/open", json=body, headers={"Origin": origin}).status_code == 403
    assert client.post("/model-files/open", json=body, headers={"Origin": "http://localhost:3000"}).status_code == 200

    def touched(store, path):
        raise AssertionError("a network path reached the file system")

    monkeypatch.setattr(recon_service, "link_model_file", touched)
    for path in (r"\\server\share\a.pbix", "//server/share/a.pbix", '"//server/share/a.pbix"'):
        assert client.post("/model-files/open", json={"path": path}).status_code == 400


def test_closing_the_file_dialog_opens_nothing(client, isolated_store, monkeypatch):
    monkeypatch.setattr("app.local.pick_model_file", lambda: None)
    res = client.post("/model-files/open", json={})
    assert res.status_code == 200 and res.json() is None and not isolated_store.files.values()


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


def test_a_website_that_sends_no_origin_is_refused(client):
    assert client.get("/connections", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403
    page = {"Origin": "http://localhost:3000", "Sec-Fetch-Site": "cross-site"}  # localhost -> 127.0.0.1
    assert client.get("/connections", headers=page).status_code == 200


@pytest.mark.parametrize("path", NETWORK)
def test_network_paths_are_never_looked_at(client, tmp_path, looked_at, path):
    assert client.post("/connections", json={"platform": "pbip", "pbip_dir": path}).status_code == 400

    project = tmp_path / "project"
    shutil.copytree(PBIP, project)
    (project / "Stock.Report" / "definition.pbir").write_text(
        json.dumps({"datasetReference": {"byPath": {"path": path}}}), encoding="utf-8"
    )
    reader = PbipProject(project)
    report = reader.report_dirs[0]
    assert reader.model_for_report(report) == reader.model_dirs[0]  # falls back to the model next to it
    with pytest.raises(NotFoundError):
        reader.visuals(report, path)
    with pytest.raises(NotFoundError):
        reader.visuals(report, "../pages/overview")
    assert not [p for p in looked_at if "server" in p]


@pytest.mark.parametrize("member", [*NETWORK, "../out.txt", "..\\out.txt", "C:/out.txt", "C:out.txt", "/out.txt"])
def test_a_zip_that_points_elsewhere_is_refused_by_name(tmp_path, looked_at, member):
    path = tmp_path / "p.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("a.SemanticModel/x.tmdl", "")
        info = zipfile.ZipInfo("x")
        info.filename = member
        z.writestr(info, "x")
    with pytest.raises(ValueError, match="Unsafe path"):
        load_model_file(path)
    assert not [p for p in looked_at if "server" in p]


@pytest.mark.parametrize("before", ["\t", "\n", '"\t', '"\t"', '\t"\n"', "\u00a0", '"\u00a0"', "\x00"])
def test_nothing_in_front_of_a_network_path_gets_it_opened(client, looked_at, before):
    for path in (before + "//server/share/a.pbix", before + r"\\server\share\a.pbix"):
        assert client.post("/model-files/open", json={"path": path}).status_code == 400
    assert not [p for p in looked_at if "server" in p]
