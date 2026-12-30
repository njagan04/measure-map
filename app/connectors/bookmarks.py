"""The bookmarks of a report: which items on a page each one shows or hides.

Follows Microsoft's published format for the newer reports (definition/bookmarks)
and the same content inside the settings of older ones (Report/Layout). Filters,
sorting and formatting that a bookmark also stores are left out: the app doesn't show values.
"""

from __future__ import annotations

import json
import re
import zipfile
from pathlib import Path


def _dict(value, *keys) -> dict:
    for key in keys:
        value = value.get(key) if isinstance(value, dict) else None
    return value if isinstance(value, dict) else {}


def _list(value) -> list:
    return value if isinstance(value, list) else []


def _groups(groups: dict) -> dict[str, bool]:
    out = {}
    for name, state in groups.items():
        out |= {name: _dict(state).get("isHidden") is True} | _groups(_dict(state, "children"))
    return out


def parse_bookmark(raw: dict, chains: dict[str, dict[str, list]]) -> dict:
    """`chains`: per page, every item with itself and the groups it is in (see `chain_of`)."""
    options, state = _dict(raw, "options"), _dict(raw, "explorationState")
    hides: dict[str, dict[str, bool]] = {}
    for page, section in _dict(state, "sections").items():
        items = _groups(_dict(section, "visualContainerGroups"))
        for name, visual in _dict(section, "visualContainers").items():
            items[name] = _dict(visual, "singleVisual", "display").get("mode") == "hidden"
        if options.get("applyOnlyToTargetVisuals") is True:
            targets = {t for t in _list(options.get("targetVisualNames")) if isinstance(t, str)}
            wanted = targets | {link[0] for t in targets for link in chains.get(page, {}).get(t, [])}
            items = {name: hidden for name, hidden in items.items() if name in wanted}
        if items and options.get("suppressDisplay") is not True:
            hides[page] = items
    page = state.get("activeSection")
    return {
        "id": str(raw.get("name", "")),
        "name": str(raw.get("displayName") or raw.get("name", "")),
        "page": page if isinstance(page, str) and options.get("suppressActiveSection") is not True else None,
        "hides": hides,
    }


def _flat(entries) -> list[dict]:
    """Bookmarks in the report's order, without the groups they are in."""
    out = []
    for entry in _list(entries):
        children = _dict(entry).get("children")
        out += _flat(children) if children else [entry] if isinstance(entry, dict) else []
    return out


def _raw_bookmarks(path: Path) -> list[dict]:
    files: dict[str, bytes] = {}
    wanted = re.compile(r"(^|/)(definition/bookmarks/[^/]+\.json|Report/Layout|[^/]*\.Report/report\.json)$")
    if path.suffix.lower() == ".pbip":
        reports = sorted(path.parent.glob("*.Report"))
        report = next((r for r in reports if r.stem == path.stem), reports[0] if reports else None)
        for f in [*report.glob("definition/bookmarks/*.json"), *report.glob("report.json")] if report else []:
            files[f.as_posix()] = f.read_bytes()
    elif zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            files = {n: z.read(n) for n in z.namelist() if wanted.search(n)}
    order, found = [], {}
    for name, data in files.items():
        content = json.loads(data.decode("utf-16-le" if name.endswith("Layout") else "utf-8-sig").lstrip("\ufeff"))
        if name.endswith("/bookmarks.json"):
            for item in _list(_dict(content).get("items")):
                order += _list(_dict(item).get("children")) or [_dict(item).get("name")]
        elif name.endswith(".bookmark.json"):
            found[_dict(content).get("name")] = _dict(content)
        else:  # an older report keeps them in its settings, as text
            config = _dict(content).get("config") or "{}"
            return _flat(_dict(json.loads(config) if isinstance(config, str) else config).get("bookmarks"))
    return sorted(found.values(), key=lambda b: order.index(b.get("name")) if b.get("name") in order else len(order))


def read_bookmarks(path: Path, chains: dict[str, dict[str, list]]) -> list[dict]:
    try:
        return [parse_bookmark(raw, chains) for raw in _raw_bookmarks(path)]
    except (ValueError, OSError):  # a report opens without its bookmarks rather than not at all
        return []
