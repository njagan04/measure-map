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
    return {k: v for k, v in look.items() if v is not None}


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
    for key in ("fill", "line", "colour", "title_colour", "back_colour", "border"):
        if key in out:
            out[key] = _css(out[key], theme, look.get(clear.get(key, "")))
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
