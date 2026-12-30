"""How a report looks: its theme, and the colours, images and text of what is on a page.

Colours are kept as the file has them (a hex value, or a place in the theme) and
turned into CSS by `css_look`, once the theme is known.
"""

from __future__ import annotations

import base64
import json
import re
import zipfile
from pathlib import Path

RESOURCES = "StaticResources/RegisteredResources/"
IMAGES = {
    **{".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif"},
    **{".svg": "image/svg+xml", ".webp": "image/webp", ".bmp": "image/bmp"},
}
MAX_IMAGE = 20_000_000
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
_COLOURS = ["#118DFF", "#12239E", "#E66C37", "#6B007B", "#E044A7", "#744EC2", "#D9B300", "#D64550"]
DEFAULT_THEME = ["#FFFFFF", "#252423", *_COLOURS]  # background, foreground, then the data colours


def _dig(value, *keys):
    for key in keys:
        value = value.get(key) if isinstance(value, dict) else None
    return value


def _plain(value):
    """'text' -> text, 12D -> 12.0, true -> True"""
    raw = _dig(value, "expr", "Literal", "Value")
    if not isinstance(raw, str):
        return None
    if raw.startswith("'"):
        return raw[1:-1].replace("''", "'")
    if raw in ("true", "false"):
        return raw == "true"
    try:
        return float(raw.rstrip("DLM"))
    except ValueError:
        return None


def _saved(value) -> str | None:
    """A value saved in a filter, as text: 'North' -> North, datetime'2026-12-31T00:00:00' -> 2026-12-31."""
    raw = _dig(value, "Literal", "Value")
    if not isinstance(raw, str):
        return None
    if raw.startswith("datetime'"):
        return raw[9:19]
    if raw == "null":
        return "(Blank)"
    plain = _plain({"expr": value})
    return raw.rstrip("DLM") if isinstance(plain, float) else str(plain) if plain is not None else None


def _chosen(general) -> str | None:
    """What a slicer was set to when the report was saved."""
    saved = _dig(general, "filter", "filter") or _dig(general, "filter")
    where = _dig(saved, "Where")
    if not isinstance(where, list) or not where:
        return None
    values = _dig(where[0], "Condition", "In", "Values")
    if len(where) > 1 or not isinstance(values, list) or len(values) != 1 or not isinstance(values[0], list):
        return "Multiple selections"
    names = _dig(where[0], "Annotations", "filterExpressionMetadata", "valueMap")  # a field parameter: how it is shown
    if isinstance(names, list) and names and isinstance(name := _dig(names[0], "0"), str):
        return name
    texts = [_saved(v) for v in values[0]]
    return ", ".join(texts) if texts and all(texts) else None


def _colour(value):
    colour = _dig(value, "solid", "color")
    plain = _plain(colour)
    if isinstance(plain, str) and _HEX.match(plain):
        return plain
    place = _dig(colour, "expr", "ThemeDataColor")
    return [place.get("ColorId", 0), place.get("Percent", 0)] if isinstance(place, dict) else None


def _image(value) -> str | None:
    item = _dig(value, "expr", "ResourcePackageItem", "ItemName")
    return item if isinstance(item, str) else None


def _properties(objects, name: str) -> dict:
    """The settings of one card in the Format pane, without those for hovering or for single values."""
    out: dict = {}
    entries = _dig(objects, name)
    for entry in entries if isinstance(entries, list) else []:
        selector = _dig(entry, "selector") or {}
        if not selector or selector.get("id") == "default":
            out |= _dig(entry, "properties") or {}
    return out


def _lines(objects) -> list | None:
    """The text of a text box: per paragraph its alignment and its pieces, each with its own size and colour."""
    out = []
    paragraphs = _properties(objects, "general").get("paragraphs")
    for paragraph in paragraphs if isinstance(paragraphs, list) else []:
        pieces = []
        runs = _dig(paragraph, "textRuns")
        for run in runs if isinstance(runs, list) else []:
            style = _dig(run, "textStyle") or {}
            colour, size = _dig(style, "color"), re.match(r"([\d.]{1,5})(pt|px)$", str(_dig(style, "fontSize")))
            pieces.append(
                _said(
                    text=str(_dig(run, "value") or ""),
                    colour=colour if isinstance(colour, str) and _HEX.match(colour) else None,
                    size=size[0] if size else None,
                    bold=_dig(style, "fontWeight") == "bold" or None,
                    italic=_dig(style, "fontStyle") == "italic" or None,
                )
            )
        align = _dig(paragraph, "horizontalTextAlignment")
        out.append(_said(align=align if align in ("center", "right") else None, runs=pieces))
    return out or None


def _link(container) -> dict | None:
    """What a click on a button, shape or image does in the report: open a bookmark, a page, or go back."""
    link = _properties(container, "visualLink")
    kind, place = _plain(link.get("type")), _plain(link.get("bookmark")) or _plain(link.get("navigationSection"))
    if _plain(link.get("show")) is False or kind not in ("Bookmark", "PageNavigation", "Back"):
        return None
    return {"kind": kind, "to": place} if place or kind == "Back" else None


def look_of(objects, container) -> dict:
    fill, line, text = (_properties(objects, k) for k in ("fill", "outline", "text"))
    title, back, border = (_properties(container, k) for k in ("title", "background", "border"))
    label = _properties(objects, "labels")
    look = {
        "fill": None if _plain(fill.get("show")) is False else _colour(fill.get("fillColor")),
        "fill_clear": _plain(fill.get("transparency")),
        "line": None if _plain(line.get("show")) is False else _colour(line.get("lineColor")),
        "line_clear": _plain(line.get("transparency")),
        "line_width": _plain(line.get("weight")),
        "shape": _plain(_properties(objects, "shape").get("tileShape")),
        "icon": _plain(_properties(objects, "icon").get("shapeType")),
        "text": None if _plain(text.get("show")) is False else _plain(text.get("text")),
        "colour": _colour(text.get("fontColor")) or _colour(label.get("color")),
        "size": _plain(text.get("fontSize")) or _plain(label.get("fontSize")),
        "align": _plain(text.get("horizontalAlignment")),
        "bold": _plain(text.get("bold")),
        "italic": _plain(text.get("italic")),
        "lines": _lines(objects),
        "link": _link(container),
        "image": _image(_properties(objects, "general").get("imageUrl")),
        "mode": _plain(_properties(objects, "data").get("mode")),
        "title": _plain(title.get("show")),
        "title_colour": _colour(title.get("fontColor")),
        "back": _plain(back.get("show")),
        "back_colour": None if _plain(back.get("show")) is False else _colour(back.get("color")),
        "back_clear": _plain(back.get("transparency")),
        "header": _plain(_properties(objects, "header").get("show")),
        "border": _colour(border.get("color")) if _plain(border.get("show")) else None,
    }
    return {k: v for k, v in look.items() if v is not None} | _chart_look(objects, container)


def _said(**values) -> dict:
    return {k: v for k, v in values.items() if v is not None}


def _series(objects) -> list:
    """The values of the legend that were given a colour: [name, colour], in the file's order."""
    out: dict = {}
    entries = _dig(objects, "dataPoint")
    for entry in entries if isinstance(entries, list) else []:
        data = _dig(entry, "selector", "data")
        colour = _colour(_dig(entry, "properties", "fill"))
        if isinstance(data, list) and len(data) == 1 and colour:
            compared = _dig(data[0], "scopeId", "Comparison")
            name = _plain({"expr": _dig(compared, "Right")})
            if isinstance(name, float):
                name = f"{name:g}"
            if isinstance(name, str):
                out.setdefault((_dig(compared, "Left", "Column", "Property"), name), colour)
    return [[field, name, colour] for (field, name), colour in out.items()]


def _by_field(objects, card: str, setting: str, read) -> dict:
    """A setting made for one field, by the field's name in the query."""
    out = {}
    entries = _dig(objects, card)
    for entry in entries if isinstance(entries, list) else []:
        field = _dig(entry, "selector", "metadata")
        value = read(_dig(entry, "properties", setting))
        if isinstance(field, str) and value is not None and not _dig(entry, "selector", "data"):
            out[field] = value
    return out


def _chart_look(objects, container) -> dict:
    """How a chart, table or slicer is set up. Only what the file says: the rest is Power BI's default."""

    def axis(name: str) -> dict:
        at = _properties(objects, name)
        return _said(
            show=_plain(at.get("show")),
            size=_plain(at.get("fontSize")),
            colour=_colour(at.get("labelColor")),
            title=_plain(at.get("showAxisTitle")),
            grid=_plain(at.get("gridlineShow")),
            grid_colour=_colour(at.get("gridlineColor")),
            grid_width=_plain(at.get("gridlineThickness")),
        )

    general, choice = (_properties(objects, k) for k in ("general", "selection"))
    legend, head, cells, header, items, title, pad = (
        *(_properties(objects, k) for k in ("legend", "columnHeaders", "values", "header", "items")),
        *(_properties(container, k) for k in ("title", "padding")),
    )
    mood = _properties(objects, "sentimentColor")
    look = {
        "x": axis("categoryAxis"),
        "y": axis("valueAxis"),
        "legend": _said(
            show=_plain(legend.get("show")),
            at=_plain(legend.get("position")),
            size=_plain(legend.get("fontSize")),
            colour=_colour(legend.get("labelColor")),
        ),
        "head": _said(
            size=_plain(head.get("fontSize")),
            colour=_colour(head.get("fontColor")),
            back_colour=_colour(head.get("backColor")),
            line_colour=_colour(head.get("outlineColor")),
            bold=_plain(head.get("bold")),
        ),
        "slicer": _said(
            text=_plain(header.get("text")),
            size=_plain(header.get("textSize")),
            colour=_colour(header.get("fontColor")),
            bold=_plain(header.get("bold")),
            item_size=_plain(items.get("textSize")),
            item_colour=_colour(items.get("fontColor")),
            item_back_colour=_colour(items.get("background")),
            back_colour=_colour(header.get("background")),
            line_colour=_colour(general.get("outlineColor")),
            item_space=_plain(items.get("padding")),
            one=_plain(choice.get("strictSingleSelect")),
            single=_plain(choice.get("singleSelect")),
            across=_plain(general.get("orientation")) == 1 or None,
            chosen=_chosen(general),
        ),
        "mood": _said(
            up_colour=_colour(mood.get("sentimentColorFavourable")),
            down_colour=_colour(mood.get("sentimentColorAdverse")),
            sum_colour=_colour(mood.get("sentimentColorTotal")),
        ),
        "cell_size": _plain(cells.get("fontSize")),
        "labels": _plain(_properties(objects, "labels").get("show")),
        "names": _plain(_properties(objects, "categoryLabels").get("show")),
        "names_size": _plain(_properties(objects, "categoryLabels").get("fontSize")),
        "total": _plain(_properties(objects, "total").get("totals")),
        "base_colour": _colour(_properties(objects, "dataPoint").get("fill"))
        or _colour(_properties(objects, "dataPoint").get("defaultColor")),
        "series": _series(objects),
        "widths": _by_field(objects, "columnWidth", "value", _plain),
        "field_colours": _by_field(objects, "dataPoint", "fill", _colour),
        "title_size": _plain(title.get("fontSize")),
        "title_bold": _plain(title.get("bold")),
        "title_align": _plain(title.get("alignment")),
        "padding": [_plain(pad.get(side)) for side in ("top", "right", "bottom", "left")] if pad else None,
    }
    return {k: v for k, v in look.items() if v is not None and v != {} and v != []}


def page_look(meta: dict) -> dict:
    back = _properties(meta.get("objects"), "background")
    look = {
        "back_colour": _colour(back.get("color")),
        "back_clear": _plain(back.get("transparency")),
        "image": _image(_dig(back.get("image"), "image", "url")),
    }
    return {k: v for k, v in look.items() if v is not None}


def _css(colour, theme: list[str], clear) -> str | None:
    if isinstance(colour, list):
        place, percent = colour
        colour = theme[place] if isinstance(place, int) and 0 <= place < len(theme) else None
    else:
        percent = 0
    if not isinstance(colour, str) or not _HEX.match(colour):
        return None
    parts = [int(colour[i : i + 2], 16) for i in (1, 3, 5)]
    towards = 255 if percent > 0 else 0
    parts = [round(c + (towards - c) * min(abs(percent), 1)) for c in parts]
    seen = 1 - min(max(clear if isinstance(clear, float) else 0, 0), 100) / 100
    return f"rgb({parts[0]} {parts[1]} {parts[2]} / {seen:g})"


def css_look(look: dict, theme: list[str]) -> dict:
    """The same look with its colours as CSS."""
    clear = {"fill": "fill_clear", "line": "line_clear", "back_colour": "back_clear"}
    out = {k: v for k, v in look.items() if not k.endswith("_clear")}
    for key, value in out.items():
        if key in ("fill", "line", "border") or key.endswith("colour"):
            out[key] = _css(value, theme, look.get(clear.get(key, "")))
        elif key == "series":
            out[key] = [[field, name, _css(colour, theme, None)] for field, name, colour in value]
        elif key == "field_colours":
            out[key] = {field: _css(colour, theme, None) for field, colour in value.items()}
        elif isinstance(value, dict):
            out[key] = css_look(value, theme)
    return out


# ------------------------------------------------------------- files in the report
def _files(path: Path):
    """(name, size, how to read it) of everything in the report's resources."""
    if path.suffix.lower() == ".pbip":
        for f in path.parent.glob("*.Report/StaticResources/**/*"):
            if f.is_file():
                yield f.as_posix(), f.stat().st_size, f.read_bytes
    elif zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            for info in z.infolist():
                if "StaticResources/" in info.filename:
                    yield info.filename, info.file_size, lambda info=info: z.read(info)


def read_theme(path: Path) -> list[str]:
    """Background, foreground, then the data colours: the report's own theme over Power BI's."""
    theme: dict = {}
    try:
        found = list(_json_files(path))
    except (OSError, ValueError, zipfile.BadZipFile):
        found = []
    for _, values in sorted(found, key=lambda f: f[0]):
        theme |= {k: values[k] for k in ("background", "foreground", "dataColors") if values.get(k)}
    colours = theme.get("dataColors")
    return [
        theme.get("background", DEFAULT_THEME[0]),
        theme.get("foreground", DEFAULT_THEME[1]),
        *(colours if isinstance(colours, list) else _COLOURS),
    ]


def _json_files(path: Path):
    for name, size, read in _files(path):
        if name.lower().endswith(".json") and size < MAX_IMAGE:
            values = json.loads(read().decode("utf-8-sig"))
            if isinstance(values, dict):
                yield RESOURCES in name, values


def data_url(data: bytes, kind: str) -> str:
    return f"data:{kind};base64,{base64.b64encode(data).decode()}"


def read_image(path: Path, name: str) -> str | None:
    """One of the report's own images. The name is only compared with what is there, never used as a path."""
    for found, size, read in _files(path):
        kind = IMAGES.get(Path(found).suffix.lower())
        if RESOURCES in found and found.rsplit("/", 1)[-1] == name and kind and size <= MAX_IMAGE:
            return data_url(read(), kind)
    return None
