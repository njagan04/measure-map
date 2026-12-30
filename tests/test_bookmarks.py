"""Bookmarks and the buttons that open them, in a made-up report saved in both formats."""

import json
import shutil
from pathlib import Path

import pytest

from app.connectors.bookmarks import parse_bookmark
from app.main import Api

SAMPLE = Path(__file__).resolve().parent.parent / "fixtures" / "sample_pbip"


def text(value):
    return {"expr": {"Literal": {"Value": f"'{value}'"}}}


def button(kind, to=None, show="true"):
    link = {"show": {"expr": {"Literal": {"Value": show}}}, "type": text(kind)}
    if to:
        link["bookmark" if kind == "Bookmark" else "navigationSection"] = text(to)
    return {"visualType": "actionButton", "visualContainerObjects": {"visualLink": [{"properties": link}]}}


def bookmark(name, shown, hidden, group_hidden, **options):
    display = {"singleVisual": {"display": {"mode": "hidden"}}}
    items = {n: {"singleVisual": {}} for n in shown} | dict.fromkeys(hidden, display)
    section = {"visualContainers": items, "visualContainerGroups": {"box": {"isHidden": group_hidden}}}
    state = {"activeSection": "overview", "sections": {"overview": section}}
    return {"name": name, "displayName": name.title(), "options": options, "explorationState": state}


CARD, TABLE = "avg_price_card", "stock_value_table"
BOOKMARKS = [bookmark("table", [TABLE], [CARD], False), bookmark("card", [CARD], [TABLE], True)]


def make_report(folder: Path) -> Path:
    """The sample report with a table in a hidden group, a second page, two bookmarks and buttons."""
    shutil.copytree(SAMPLE, folder)
    definition = folder / "Stock.Report" / "definition"

    def write(path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")

    def item(page, name, x, y, w=160, h=50, **more):
        place = {"x": x, "y": y, "z": x + y, "width": w, "height": h}
        write(definition / "pages" / page / "visuals" / name / "visual.json", {"name": name, "position": place, **more})

    def visual(name):
        path = definition / "pages" / "overview" / "visuals" / name / "visual.json"
        return json.loads(path.read_text(encoding="utf-8"))["visual"]

    item("overview", CARD, 40, 120, 300, 200, visual=visual(CARD))
    item("overview", "box", 400, 120, 500, 300, visualGroup={"displayName": "Box"}, isHidden=True)
    item("overview", TABLE, 0, 0, 500, 300, visual=visual(TABLE), parentGroupName="box")
    item("overview", "to_table", 40, 20, visual=button("Bookmark", "table"))
    item("overview", "to_card", 240, 20, visual=button("Bookmark", "card"))
    item("overview", "to_page", 440, 20, visual=button("PageNavigation", "second"))
    item("overview", "off", 640, 20, visual=button("Bookmark", "card", show="false"))
    item("second", "back", 40, 20, visual=button("Back"))
    write(definition / "pages" / "second" / "page.json", {"name": "second", "displayName": "Second"})
    write(definition / "pages" / "pages.json", {"pageOrder": ["overview", "second"]})
    for b in reversed(BOOKMARKS):
        write(definition / "bookmarks" / f"{b['name']}.bookmark.json", b)
    write(definition / "bookmarks" / "bookmarks.json", {"items": [{"name": "g", "children": ["table", "card"]}]})
    return folder / "Stock.pbip"


def test_a_button_opens_a_bookmark_a_page_or_goes_back(tmp_path):
    overview = Api(tmp_path / "data")._load(make_report(tmp_path / "report"))
    first, second = overview["pages"]

    links = [d["look"]["link"] for d in first["decorations"] if d["look"].get("link")]
    assert links == [
        {"kind": "Bookmark", "to": "table"},
        {"kind": "Bookmark", "to": "card"},
        {"kind": "PageNavigation", "to": "second"},
    ]
    assert [d["look"]["link"]["kind"] for d in second["decorations"]] == ["Back"]
    assert [b["name"] for b in overview["bookmarks"]] == ["Table", "Card"]  # in the report's order
    assert overview["bookmarks"][0]["hides"] == {"overview": {"box": False, TABLE: False, CARD: True}}
    chains = {v["chain"][0][0]: v["chain"] for v in first["visuals"]}
    assert chains == {CARD: [[CARD, False]], TABLE: [[TABLE, False], ["box", True]]}


def test_an_older_report_keeps_its_bookmarks_in_its_settings(tmp_path):
    path = make_report(tmp_path / "report")
    shutil.rmtree(path.parent / "Stock.Report" / "definition")
    config = json.dumps({"bookmarks": [{"name": "g", "children": BOOKMARKS[:1]}, BOOKMARKS[1]]})
    legacy = path.parent / "Stock.Report" / "report.json"
    legacy.write_text(json.dumps({"config": config, "sections": []}), encoding="utf-8")
    assert [b["id"] for b in Api(tmp_path / "data")._load(path)["bookmarks"]] == ["table", "card"]


def test_a_bookmark_changes_only_what_it_was_told_to():
    chains = {"overview": {TABLE: [[TABLE, False], ["box", True]], CARD: [[CARD, False]]}}
    only = bookmark("b", [TABLE], [CARD], False, applyOnlyToTargetVisuals=True, targetVisualNames=[TABLE])
    assert parse_bookmark(only, chains)["hides"] == {"overview": {"box": False, TABLE: False}}
    assert parse_bookmark(bookmark("b", [], [CARD], True, suppressDisplay=True), chains)["hides"] == {}
    assert parse_bookmark(bookmark("b", [], [], True, suppressActiveSection=True), chains)["page"] is None


@pytest.mark.parametrize("damaged", [{}, {"options": [], "explorationState": {"sections": {"p": 3}}}, {"name": None}])
def test_a_damaged_bookmark_changes_nothing(damaged):
    assert parse_bookmark(damaged, {})["hides"] == {}
