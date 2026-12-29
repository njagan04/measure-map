"""How a report looks: its colours and images, and its real pages from an exported PDF."""

from __future__ import annotations

import json
import zipfile

import pytest
from PIL import Image

from app.connectors.look import css_look, look_of, read_image, read_theme
from app.connectors.model_file import LoadedPage
from app.engine.library import Library
from app.engine.pictures import match_pages, render_page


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


def test_real_pages_come_from_the_pdf_without_its_margins(tmp_path):
    pages = [LoadedPage(id=i, name=i, hidden=i == "tip") for i in ("one", "tip", "two")]
    sheets = []
    for colour in ("red", "blue"):
        sheet = Image.new("RGB", (1280, 1000), "white")  # taller than the page: a margin above and below
        sheet.paste(colour, (0, 140, 1280, 860))
        sheets.append(sheet)
    pdf = tmp_path / "report.pdf"
    sheets[0].save(pdf, save_all=True, append_images=sheets[1:])
    assert match_pages(pdf, pages) == ["one", "two"]  # the hidden page is not in it
    import base64
    import io

    picture = Image.open(io.BytesIO(base64.b64decode(render_page(pdf, 1, [1280, 720]).split(",")[1])))
    assert abs(picture.width / picture.height - 1280 / 720) < 0.01
    assert picture.getpixel((5, 5))[2] > 200 and picture.getpixel((5, 5))[0] < 60
    with pytest.raises(ValueError, match="has 2 pages, but this report has 1"):
        match_pages(pdf, pages[:1])
    Image.new("RGB", (20, 4000)).save(tmp_path / "thin.pdf")  # would be 480,000 pixels tall at full width
    thin = render_page(tmp_path / "thin.pdf", 0, [20, 4000])
    assert max(Image.open(io.BytesIO(base64.b64decode(thin.split(",")[1]))).size) <= 2401
    (tmp_path / "bad.pdf").write_text("no")
    with pytest.raises(ValueError, match="could not be read"):
        match_pages(tmp_path / "bad.pdf", pages)


def test_a_pdf_next_to_the_report_is_found(tmp_path):
    library = Library(tmp_path / "data")
    assert library.pdf(tmp_path / "a.pbix") is None
    (tmp_path / "a.pdf").write_bytes(b"x")
    assert library.pdf(tmp_path / "a.pbix") == tmp_path / "a.pdf"
