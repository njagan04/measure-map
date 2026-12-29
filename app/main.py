"""Measure Map: a Windows app that shows the lineage of a Power BI file and compares its numbers with Excel.

The window shows the page in `app/ui`, which calls the methods of `Api`
directly. There is no web server and no open port, and the page never gives
a path: files are only picked in the Windows dialog or from the recent list.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from app.connectors.look import read_image
from app.connectors.model_file import MODEL_FILES, LoadedModel
from app.engine.data_reconciliation import reconcile_datasets
from app.engine.excel_export import export_data_reconciliation, export_rows
from app.engine.extraction import build_graph
from app.engine.graph_store import GraphStore
from app.engine.library import Library
from app.engine.mapping import suggest_mapping
from app.engine.model_insights import build_overview
from app.engine.pictures import exported_since, match_pages, render_page
from app.engine.trace import trace
from app.models.data_reconciliation import DataReconciliation, ReconciliationConfig
from app.sources.files import SUPPORTED_EXTENSIONS, list_sheets, read_dataset

UI = Path(__file__).parent / "ui" / "index.html"
SHOWN_ROWS = 1000  # the Excel export has every row
SIDES = ("left", "right")


def data_folder() -> Path:
    custom = os.environ.get("MEASURE_MAP_DATA_DIR")
    return Path(custom) if custom else Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Measure Map"


def safe_name(name: str) -> str:
    """A file name Windows accepts, from a name in the report."""
    return "".join("_" if c in '<>:"/\\|?*' or ord(c) < 32 else c for c in name)[:100]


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
        self._pdf: tuple[Path, list[str]] | None = None  # the real pages, and which page each one is
        self._asked: float | None = None  # when Power BI was opened to make the PDF
        self._files: dict[str, Path] = {}
        self._result: DataReconciliation | None = None

    # ------------------------------------------------------- power bi file
    def start(self) -> dict | None:
        """A file given when the app was started (dropped on its icon)."""
        path, self._start = self._start, None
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

    def export_lineage(self, node_id: str) -> str | None:
        result = self.trace(node_id)
        path = self._save_as(f"{result['name']} lineage")
        if path is None:
            return None
        groups = [
            ("Comes from", [n for n in result["nodes"] if n["side"] == "up"]),
            ("On this page", [n for n in result["nodes"] if n["side"] == "root" and n["id"] != node_id]),
            ("Used by", [n for n in result["nodes"] if n["side"] == "down"]),
            ("May be affected", result["impact"]["maybe"] if result["impact"] else []),
        ]
        formulas = {m.id: m.dax_expression for m in self._model.measures}
        rows = [
            [how, n["type"].replace("_", " ").title(), n["name"], n["where"] or "", formulas.get(n["id"], "")]
            for how, nodes in groups
            for n in sorted(nodes, key=lambda n: (n["type"], n["where"] or "", n["name"]))
        ]
        headers = ["How", "Type", "Name", "Page or table", "Formula"]
        export_rows(f"{result['name']} ({result['type'].lower()})", headers, rows, str(path))
        return str(path)

    def _load(self, path: Path, reread: bool = False) -> dict:
        with self._lock:
            model = self._library.load(path, reread)
            graph = build_graph(model)
            overview = build_overview(model, graph)
            self._path, self._model, self._graph, self._pdf, self._asked = path, model, graph, None, None
            pdf = self._library.pdf(path)
            if pdf:
                try:
                    self._pdf = pdf, match_pages(pdf, model.pages)
                except ValueError as e:
                    model.warnings.append(str(e))
        return overview | {"pictures": self._pictures()}

    # ----------------------------------------------------- how a page looks
    def _pictures(self) -> dict | None:
        if self._pdf is None:
            return None
        pdf, pages = self._pdf
        made = pdf.stat().st_mtime
        older = self._path.exists() and made < self._path.stat().st_mtime
        return {
            "pages": pages,
            "name": "Power BI" if pdf.parent == self._library.folder else pdf.name,
            "made": made * 1000,
            "older": older,
        }

    def pictures_pick(self) -> dict | None:
        """Take the real pages from the PDF Power BI exported."""
        if self._model is None:
            raise ValueError("Open a Power BI file first.")
        pdf = self._pick("PDF files", (".pdf",))
        if pdf is None:
            return None
        self._pdf = pdf, match_pages(pdf, self._model.pages)
        self._library.set_pdf(self._path, pdf)
        return self._pictures()

    def pictures_open(self) -> bool:
        """Open the report in Power BI, where the person exports it as PDF."""
        if self._path is None or not self._path.exists():
            raise ValueError("The Power BI file is not where it was. Open it again first.")
        self._asked = time.time()
        os.startfile(self._path)
        return True

    def pictures_find(self) -> dict | None:
        """The PDF Power BI has made since then, once it is complete and has this report's pages."""
        if self._asked is None or self._path is None:
            return None
        for pdf in exported_since(self._asked, self._path):
            try:
                pages = match_pages(pdf, self._model.pages)
                self._pdf = self._library.keep_pdf(self._path, pdf), pages
            except (ValueError, OSError):  # still being written, or another report's
                continue
            self._asked = None
            return self._pictures()
        return None

    def page_picture(self, page_id: str) -> str | None:
        if self._pdf is None or page_id not in self._pdf[1]:
            return None
        pdf, pages = self._pdf
        size = next(p.size for p in self._model.pages if p.id == page_id)
        return render_page(pdf, pages.index(page_id), size)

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
        self._result = None
        if chosen.value_columns:
            self._result = reconcile_datasets(left, right, chosen)
            out["result"] = self._result.model_dump(mode="json", exclude={"rows", "config"}) | {
                "keys": self._result.key_labels(),
                "values": self._result.value_labels(),
                "rows": [r.model_dump(mode="json") for r in self._result.rows[:SHOWN_ROWS]],
                "row_count": len(self._result.rows),
            }
        return out

    def export_compare(self) -> str | None:
        if self._result is None:
            raise ValueError("Compare two files first.")
        path = self._save_as("Comparison")
        if path:
            export_data_reconciliation(self._result, str(path))
        return str(path) if path else None

    # ------------------------------------------------------------ dialogs
    def _pick(self, label: str, extensions: list[str] | tuple[str, ...]) -> Path | None:
        import webview

        kinds = (f"{label} ({';'.join('*' + e for e in extensions)})",)
        picked = self._window.create_file_dialog(webview.FileDialog.OPEN, file_types=kinds)
        return Path(picked[0]) if picked else None

    def _save_as(self, name: str) -> Path | None:
        import webview

        picked = self._window.create_file_dialog(
            webview.FileDialog.SAVE, save_filename=f"{safe_name(name)}.xlsx", file_types=("Excel file (*.xlsx)",)
        )
        if not picked:
            return None
        return Path(picked if isinstance(picked, str) else picked[0]).with_suffix(".xlsx")


def main() -> None:
    import webview

    api = Api(data_folder(), Path(sys.argv[1]) if len(sys.argv) > 1 else None)
    api._window = webview.create_window(
        "Measure Map", UI.as_uri(), js_api=api, width=1440, height=880, min_size=(1000, 620), background_color="#f3f2f1"
    )
    webview.start(gui="edgechromium")
