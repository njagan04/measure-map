"""How a report looks: its colours and images, and its real pages from an exported PDF."""

from __future__ import annotations

import json
import zipfile

from app.connectors.look import css_look, look_of, read_image, read_theme
from app.connectors.pbip import chain_of, parse_visual_json


def _literal(value):
    return {"expr": {"Literal": {"Value": value}}}


def _theme(place, percent):
    return {"solid": {"color": {"expr": {"ThemeDataColor": {"ColorId": place, "Percent": percent}}}}}


def test_colours_come_from_the_theme_and_anything_odd_is_left_out():
    objects = {
        "fill": [
            {
                "properties": {"fillColor": _theme(2, 0.5), "transparency": _literal("25D")},
                "selector": {"id": "default"},
            },
            {"properties": {"fillColor": _theme(3, 0)}, "selector": {"id": "hover"}},
        ],
        "outline": [{"properties": {"show": _literal("false"), "lineColor": _theme(2, 0)}}],
        "text": [{"properties": {"text": _literal("'It''s'"), "fontColor": {"solid": {"color": _literal("'red;}'")}}}}],
    }
    look = css_look(
        look_of(objects, {"title": [{"properties": {"show": _literal("false")}}]}), ["#fff", "#000", "#204060"]
    )
    assert look == {"fill": "rgb(144 160 176 / 0.75)", "text": "It's", "title": False}
    off = {"background": [{"properties": {"show": _literal("false"), "color": _theme(1, 0)}}]}
    assert look_of({}, off) == {"back": False}  # a colour that is switched off
    assert look_of(None, None) == {} and look_of({"fill": "x"}, []) == {}


def test_images_are_only_taken_from_the_report_itself(tmp_path):
    path = tmp_path / "a.pbix"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(
            "Report/StaticResources/SharedResources/BaseThemes/B.json",
            json.dumps({"dataColors": ["#111111"], "foreground": "#222222"}),
        )
        z.writestr("Report/StaticResources/RegisteredResources/T.json", json.dumps({"dataColors": ["#333333"]}))
        z.writestr("Report/StaticResources/RegisteredResources/logo.png", b"x")
        z.writestr("DataModel", b"secret")
    assert read_theme(path) == ["#FFFFFF", "#222222", "#333333"]
    assert read_image(path, "logo.png").startswith("data:image/png;base64,")
    assert read_image(path, "T.json") is read_image(path, "../../../DataModel") is None


def test_a_chart_is_read_as_the_report_sets_it_up():
    def column(name):
        return {"Column": {"Expression": {"SourceRef": {"Entity": "Sales"}}, "Property": name}}

    total = {"Measure": {"Expression": {"SourceRef": {"Entity": "Sales"}}, "Property": "Total"}}
    north = {"Comparison": {"Left": column("Region"), "Right": {"Literal": {"Value": "'North'"}}}}
    wells = {
        "Category": [{"field": column("Month"), "queryRef": "Sales.Month"}],
        "Series": [{"field": column("Region"), "queryRef": "Sales.Region"}],
        "Y": [{"field": total, "queryRef": "Sales.Total", "displayName": "Revenue"}],
    }
    visual = {
        "visualType": "columnChart",
        "query": {
            "queryState": {k: {"projections": v} for k, v in wells.items()},
            "sortDefinition": {"sort": [{"field": total, "direction": "Descending"}]},
        },
        "objects": {
            "valueAxis": [{"properties": {"show": _literal("false")}}],
            "dataPoint": [{"properties": {"fill": _theme(2, 0)}, "selector": {"data": [{"scopeId": north}]}}],
            "columnWidth": [{"properties": {"value": _literal("120D")}, "selector": {"metadata": "Sales.Total"}}],
        },
    }
    read = parse_visual_json("v", {"visual": visual})
    assert [(p["role"], p["name"], p["measure"]) for p in read.parts] == [
        ("Category", "Month", False),
        ("Series", "Region", False),
        ("Y", "Revenue", True),
    ]
    assert read.sort == "down"
    # a column the visual adds up itself, also when it is shown as a share of the total
    summed = {"Aggregation": {"Expression": column("Amount"), "Function": 0}}
    share = {"Arithmetic": {"Left": summed, "Right": {"ScopedEval": {}}, "Operator": 3}}
    for field in (summed, share):
        card = parse_visual_json(
            "c", {"visual": {"query": {"queryState": {"Values": {"projections": [{"field": field}]}}}}}
        )
        assert [(p["id"], p["function"]) for p in card.parts] == [("Sales[Amount]", "SUM")]
    look = css_look(read.look, ["#ffffff", "#000000", "#204060"])
    assert look["series"] == [["Region", "North", "rgb(32 64 96 / 1)"]]
    assert look["y"] == {"show": False} and look["widths"] == {"Sales.Total": 120}


def test_what_is_in_a_hidden_group_is_hidden():
    items = {"group": (True, None), "inner": (False, "group"), "chart": (False, "inner"), "card": (False, None)}
    assert chain_of(items, "chart") == [["chart", False], ["inner", False], ["group", True]]
    assert chain_of(items, "card") == [["card", False]]
    assert len(chain_of({"a": (False, "b"), "b": (False, "a")}, "a")) == 2  # a damaged file: groups inside each other


def test_a_slicer_keeps_the_value_it_was_saved_with():
    def chosen(*values, **extra):
        inside = {"In": {"Expressions": [], "Values": [[{"Literal": {"Value": v}}] for v in values]}}
        where = [{"Condition": inside, **extra}]
        look = look_of({"general": [{"properties": {"filter": {"filter": {"Where": where}}}}]}, {})
        return look.get("slicer", {}).get("chosen")

    assert chosen("'It''s'") == "It's" and chosen("2026L") == "2026" and chosen("null") == "(Blank)"
    assert chosen("datetime'2026-12-31T00:00:00'") == "2026-12-31"
    assert chosen("'a'", "'b'") == "Multiple selections"
    shown = {"filterExpressionMetadata": {"valueMap": [{"0": "By month"}]}}
    assert chosen("'''Date''[Month]'", Annotations=shown) == "By month"  # a field parameter
    for odd in (None, "x", {"filter": {"Where": "x"}}, {"Where": [None]}):
        look_of({"general": [{"properties": {"filter": odd}}]}, {})  # a damaged file must not stop the reader


def test_a_text_box_keeps_the_look_of_each_piece():
    white = {"value": "Overview", "textStyle": {"fontWeight": "bold", "fontSize": "18pt", "color": "#ffffff"}}
    odd = {"value": "x", "textStyle": {"fontSize": "1pt;}", "color": "url(x)"}}
    paragraphs = [{"textRuns": [white], "horizontalTextAlignment": "center"}, {"textRuns": [odd, None]}, "x"]
    look = css_look(look_of({"general": [{"properties": {"paragraphs": paragraphs}}]}, {}), [])
    first, second, third = look["lines"]
    assert first == {
        "align": "center",
        "runs": [{"text": "Overview", "colour": "#ffffff", "size": "18pt", "bold": True}],
    }
    assert second == {"runs": [{"text": "x"}, {"text": ""}]} and third == {"runs": []}
