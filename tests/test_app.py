"""The app as its window uses it: open a file, trace anything in it, compare two files, export."""

from __future__ import annotations

import json
import os
import shutil
import threading
from http.client import HTTPConnection
from pathlib import Path

import pytest
from openpyxl import load_workbook

from app import main
from app.main import UI, Api
from app.web import METHODS, make_server

ROOT = Path(__file__).resolve().parent.parent


def _field(kind, table, name):
    return {kind: {"Expression": {"SourceRef": {"Entity": table}}, "Property": name}}


@pytest.fixture()
def project(tmp_path):
    """A copy of the sample project, with a page filter."""
    shutil.copytree(ROOT / "fixtures" / "sample_pbip", tmp_path / "project")
    page = tmp_path / "project" / "Stock.Report" / "definition" / "pages" / "overview" / "page.json"
    data = json.loads(page.read_text(encoding="utf-8"))
    data["filterConfig"] = {"filters": [{"field": _field("Column", "Calendar", "Year")}]}
    page.write_text(json.dumps(data), encoding="utf-8")
    return tmp_path / "project" / "Stock.pbip"


@pytest.fixture()
def bim(tmp_path):
    path = tmp_path / "sales.bim"
    table = {
        "name": "Sales",
        "columns": [{"name": "Amount", "dataType": "double"}],
        "measures": [{"name": "Total", "expression": "SUM(Sales[Amount])"}],
    }
    path.write_text(json.dumps({"model": {"tables": [table]}}), encoding="utf-8")
    return path


def ids(result, side):
    return {n["id"] for n in result["nodes"] if n["side"] == side}


def test_every_kind_of_object_has_a_lineage(tmp_path, project):
    api = Api(tmp_path / "data")
    overview = api._load(project)
    page = overview["pages"][0]

    whole_page = api.trace(page["id"])
    assert ids(whole_page, "root") == {v["id"] for v in page["visuals"]}
    assert {"[Stock Value]", "Stock[Quantity]", "Stock"} <= ids(whole_page, "up")
    assert any(e["filter"] and e["from"] == "Calendar[Year]" for e in whole_page["edges"])  # the page's own filter

    # where a measure is used: other measures, and the visuals that show them
    measure = api.trace("[Stock Value]")
    assert {"[Average Buying Price]", "avg_price_card", "stock_value_table"} <= ids(measure, "down")
    assert {"from": "[Stock Value]", "to": "stock_value_table", "filter": False} in measure["edges"]
    assert measure["impact"]["risk"] in ("MEDIUM", "HIGH")

    # a table reaches the measures stored in it, and what they reach
    assert {"Stock[Quantity]", "[Stock Value]", "stock_value_table"} <= ids(api.trace("Stock"), "down")
    with pytest.raises(ValueError, match="not in this file"):
        api.trace("[Nothing]")


def test_a_file_is_only_read_and_keeps_one_entry(tmp_path, bim, monkeypatch):
    api = Api(tmp_path / "data")
    before = bim.read_bytes()
    assert [m["name"] for m in api._load(bim)["measures"]] == ["Total"]
    assert bim.read_bytes() == before

    # unchanged: opened from what was saved
    monkeypatch.setattr("app.engine.library.load_model_file", lambda path: pytest.fail("read again"))
    entry = api.recent()[0]
    assert api.open_recent(entry["id"])["counts"]["measures"] == 1
    monkeypatch.undo()

    # changed: read again, into the same entry
    bim.write_text(bim.read_text(encoding="utf-8").replace('"Total"', '"Total Sales"'), encoding="utf-8")
    assert [m["name"] for m in api.open_recent(entry["id"])["measures"]] == ["Total Sales"]
    assert [e["id"] for e in api.recent()] == [entry["id"]]

    # moved away: what was read still opens, and it says so. Forgetting it never touches the file
    os.rename(bim, tmp_path / "moved.bim")
    assert "moved" in api.open_recent(entry["id"])["warnings"][0]
    assert api.forget(entry["id"]) == []
    assert (tmp_path / "moved.bim").exists()
    with pytest.raises(ValueError, match="not in the list"):
        api.open_recent(entry["id"])


def test_a_damaged_list_or_saved_entry_is_read_again(tmp_path, bim):
    folder = tmp_path / "data"
    Api(folder)._load(bim)
    for saved in folder.glob("*.json"):
        saved.write_text("{", encoding="utf-8")
    api = Api(folder)
    assert api.recent() == []
    assert api._load(bim)["counts"]["measures"] == 1


def test_compare_two_files_and_export(tmp_path, project, monkeypatch):
    api = Api(tmp_path / "data")
    picks = iter([ROOT / "samples/powerbi_export_stock_value.csv", ROOT / "samples/finance_stock_ledger_mar2026.xlsx"])
    monkeypatch.setattr(api, "_pick", lambda label, extensions: next(picks))
    monkeypatch.setattr(api, "_save_as", lambda name: tmp_path / "out.xlsx")
    left, right = api.compare_pick("left"), api.compare_pick("right")
    sheets = {"left": left["sheets"][0], "right": right["sheets"][0]}
    out = api.compare(sheets)
    assert out["result"]["summary"]["matched"] == 3 and out["result"]["row_count"] == 6
    json.dumps(out)  # it has to reach the page

    # the person changes the columns: compare on those instead
    out["config"]["value_columns"] = out["config"]["value_columns"][:1]
    assert len(api.compare(sheets, out["config"])["result"]["values"]) == 1
    api.export_compare()
    assert "Differences" in load_workbook(tmp_path / "out.xlsx").sheetnames

    api._load(project)
    api.export_lineage("[Stock Value]")
    rows = [[c.value for c in r] for r in load_workbook(tmp_path / "out.xlsx").active.iter_rows(min_row=4)]
    assert ["Used by", "Visual", "Stock Value by Product", "Overview", None] in rows


def test_closing_a_dialog_does_nothing(tmp_path, monkeypatch):
    api = Api(tmp_path / "data")
    monkeypatch.setattr(api, "_pick", lambda *a: None)
    assert api.open() is None and api.compare_pick("left") is None and api.recent() == []


def test_the_page_never_builds_html_from_names():
    """Names in a Power BI file aren't trusted, and the page can call Python."""
    script = "".join(p.read_text(encoding="utf-8") for p in UI.parent.glob("*.js"))
    assert not [w for w in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(") if w in script]
    assert "http" not in UI.read_text(encoding="utf-8")  # nothing is loaded from the internet
    assert main.data_folder().name


def test_the_browser_version_only_answers_its_own_page(tmp_path, bim):
    server = make_server(Api(tmp_path / "data", bim), "secret", port=0)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def ask(verb, path, body=None, **headers):
        connection = HTTPConnection("127.0.0.1", server.server_port, timeout=10)
        connection.request(verb, path, body, headers)
        reply = connection.getresponse()
        return reply.status, reply.read().decode()

    ours = {"X-Measure-Map": "secret"}
    try:
        with pytest.raises(OSError):  # nobody can share the port and collect the key
            make_server(Api(tmp_path / "data"), "other", port=server.server_port)
        assert "bridge.js" in ask("GET", "/")[1]
        assert json.loads(ask("POST", "/api/start", "[]", **ours)[1])["counts"]["measures"] == 1
        assert ask("POST", "/api/trace", '["[Nothing]"]', **ours)[0] == 400
        assert ask("POST", "/api/recent", "[]")[0] == 403
        assert ask("POST", "/api/recent", "[]", **{"X-Measure-Map": "wrong"})[0] == 403
        assert "secret" not in ask("GET", "/")[1] + ask("GET", "/bridge.js")[1]
        assert ask("GET", "/", Host="evil.example")[0] == 403
        assert ask("POST", "/api/_load", '["C:/x.pbix"]', **ours)[0] == 403
        assert ask("GET", "/../main.py")[0] == 404
    finally:
        server.shutdown()
        server.server_close()
    assert all(hasattr(Api, m) for m in METHODS)


def test_the_pdf_power_bi_makes_is_picked_up_and_kept(tmp_path, project, monkeypatch):
    from PIL import Image

    temp = tmp_path / "temp" / "Power BI Desktop" / "print-job"
    temp.mkdir(parents=True)
    monkeypatch.setattr("app.engine.pictures.tempfile.gettempdir", lambda: str(tmp_path / "temp"))
    monkeypatch.setattr("app.engine.pictures.os.path.expanduser", lambda _: str(tmp_path))
    opened = []
    monkeypatch.setattr("app.main.os.startfile", opened.append, raising=False)
    api = Api(tmp_path / "data")
    pages = api._load(project)["pages"]
    sheet = Image.new("RGB", (1280, 720), "green")

    def export(name, count):
        sheet.save(temp / name, save_all=True, append_images=[sheet] * (count - 1))

    export("before.pdf", len(pages))
    os.utime(temp / "before.pdf", (1, 1))
    assert api.pictures_find() is None  # nobody asked
    api.pictures_open()
    assert opened == [project] and api.pictures_find() is None  # an old PDF is not used
    export("other report.pdf", len(pages) + 1)
    (temp / "half.pdf").write_bytes(b"%PDF-1.7")
    assert api.pictures_find() is None
    export("Stock.pdf", len(pages))
    assert api.pictures_find()["pages"] == [p["id"] for p in pages]
    shutil.rmtree(temp)  # Power BI tidies up; the pages stay, until the file is taken off the list
    assert api._load(project)["pictures"] and api.page_picture(pages[0]["id"]).startswith("data:image/jpeg")
    api.forget(api.recent()[0]["id"])
    assert not list((tmp_path / "data").glob("*.pdf"))
