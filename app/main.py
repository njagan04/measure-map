"""Measure Map: a Windows app that shows the lineage of a Power BI file and compares its numbers with Excel.

The window shows the page in `app/ui`, which calls the methods of `Api`
directly. There is no web server and no open port, and the page never gives
a path: files are only picked in the Windows dialog or from the recent list.
"""

from __future__ import annotations

import os
import sys
import threading
from pathlib import Path
from typing import Any

from app.connectors.look import read_image
from app.connectors.model_file import MODEL_FILES, LoadedModel
from app.engine.data_reconciliation import reconcile_datasets
from app.engine.extraction import build_graph
from app.engine.graph_store import GraphStore
from app.engine.library import Library
from app.engine.mapping import suggest_mapping
from app.engine.model_insights import build_overview
from app.engine.trace import trace
from app.models.data_reconciliation import ReconciliationConfig
from app.sources.files import SUPPORTED_EXTENSIONS, list_sheets, read_dataset

UI = Path(__file__).parent / "ui" / "index.html"
SHOWN_ROWS = 1000  # the page gets slow with more
SIDES = ("left", "right")


def data_folder() -> Path:
    custom = os.environ.get("MEASURE_MAP_DATA_DIR")
    return Path(custom) if custom else Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Measure Map"


class Api:
    """What the page can call. Names starting with _ are not reachable from it."""

    def __init__(self, folder: Path, start: Path | None = None):
        self._library = Library(folder)
        self._lock = threading.Lock()  # one file is read at a time
        self._window: Any = None
        self._start = start
        self._path: Path | None = None
        self._model: LoadedModel | None = None
        self._graph: GraphStore | None = None
        self._files: dict[str, Path] = {}

    # ------------------------------------------------------- power bi file
    def start(self) -> dict | None:
        """The file given when the app was started (dropped on its icon), or the open one when the page is loaded again."""
        path, self._start = self._start or self._path, None
        return self._load(path) if path else None

    def recent(self) -> list[dict]:
        return self._library.recent()

    def open(self) -> dict | None:
        path = self._pick("Power BI files", MODEL_FILES)
        return self._load(path) if path else None

    def open_recent(self, file_id: str) -> dict:
        return self._load(self._library.path(file_id))

    def forget(self, file_id: str) -> list[dict]:
        self._library.forget(file_id)
        return self.recent()

    def refresh(self) -> dict:
        if self._path is None:
            raise ValueError("Open a Power BI file first.")
        return self._load(self._path, reread=True)

    def trace(self, node_id: str) -> dict:
        if self._graph is None:
            raise ValueError("Open a Power BI file first.")
        return trace(self._graph, node_id)

    def _load(self, path: Path, reread: bool = False) -> dict:
        with self._lock:
            model = self._library.load(path, reread)
            graph = build_graph(model)
            overview = build_overview(model, graph)
            self._path, self._model, self._graph = path, model, graph
        return overview

    def image(self, name: str) -> str | None:
        """An image of the report itself: a background or a logo."""
        return read_image(self._path, name) if self._path and self._path.exists() else None

    # ------------------------------------------------------------ compare
    def compare_pick(self, side: str) -> dict | None:
        if side not in SIDES:
            raise ValueError("Pick the left or the right file.")
        path = self._pick("Excel and CSV files", sorted(SUPPORTED_EXTENSIONS))
        if path is None:
            return None
        sheets = [s.name for s in list_sheets(path)]
        self._files[side] = path
        return {"name": path.name, "sheets": sheets}

    def compare(self, sheets: dict[str, str | None], config: dict | None = None) -> dict:
        """Compare the two picked files. Without a config the columns are matched by name and content."""
        if set(self._files) != set(SIDES):
            raise ValueError("Pick both files first.")
        # read again each time, so a corrected workbook only needs saving
        left, right = (read_dataset(self._files[s], sheets.get(s)) for s in SIDES)
        chosen = ReconciliationConfig.model_validate(config) if config else suggest_mapping(left, right).config
        out: dict[str, Any] = {
            "columns": {"left": left.column_names(), "right": right.column_names()},
            "config": chosen.model_dump(mode="json"),
            "notes": left.warnings + right.warnings,
            "result": None,
        }
        if chosen.value_columns:
            result = reconcile_datasets(left, right, chosen)
            out["result"] = result.model_dump(mode="json", exclude={"rows", "config"}) | {
                "keys": result.key_labels(),
                "values": result.value_labels(),
                "rows": [r.model_dump(mode="json") for r in result.rows[:SHOWN_ROWS]],
                "row_count": len(result.rows),
            }
        return out

    # ------------------------------------------------------------ dialogs
    def _pick(self, label: str, extensions: list[str] | tuple[str, ...]) -> Path | None:
        import webview

        kinds = (f"{label} ({';'.join('*' + e for e in extensions)})",)
        picked = self._window.create_file_dialog(webview.FileDialog.OPEN, file_types=kinds)
        return Path(picked[0]) if picked else None


def main() -> None:
    import webview

    api = Api(data_folder(), Path(sys.argv[1]) if len(sys.argv) > 1 else None)
    api._window = webview.create_window(
        "Measure Map", UI.as_uri(), js_api=api, width=1440, height=880, min_size=(1000, 620), background_color="#f3f2f1"
    )
    webview.start(gui="edgechromium")
