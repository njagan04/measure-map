"""What was read from each opened file, kept so it opens at once next time.

One entry per file, whatever happens to it: a changed file is read again
into the same entry. The Power BI file itself is only ever read.
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import datetime
from pathlib import Path

from pydantic import TypeAdapter

from app.connectors.model_file import LoadedModel, load_model_file

VERSION = 4  # raise it when the reader finds more, so saved entries are read again
_MODEL = TypeAdapter(LoadedModel)


def _write(path: Path, data: bytes) -> None:
    """All or nothing: a crash halfway leaves the old file."""
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


class Library:
    def __init__(self, folder: Path):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self._index = self.folder / "index.json"

    def _entries(self) -> dict[str, dict]:
        try:
            return json.loads(self._index.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def recent(self) -> list[dict]:
        entries = [{"id": i, "name": Path(e["path"]).name, **e} for i, e in self._entries().items()]
        return sorted(entries, key=lambda e: e["opened"], reverse=True)

    def path(self, file_id: str) -> Path:
        entry = self._entries().get(file_id)
        if entry is None:
            raise ValueError("That file is not in the list any more.")
        return Path(entry["path"])

    def forget(self, file_id: str) -> None:
        entries = self._entries()
        if entries.pop(file_id, None) is not None:
            _write(self._index, json.dumps(entries).encode())
            for kind in ("json", "pdf"):
                (self.folder / f"{file_id}.{kind}").unlink(missing_ok=True)

    @staticmethod
    def _id(path: Path) -> str:
        return hashlib.sha256(os.path.normcase(os.path.abspath(path)).encode()).hexdigest()[:16]

    def pdf(self, path: Path) -> Path | None:
        """The PDF with the report's pages: the one that was picked, or one with the same name next to it."""
        picked = self._entries().get(self._id(path), {}).get("pdf")
        return next((p for p in (picked and Path(picked), path.with_suffix(".pdf")) if p and p.is_file()), None)

    def keep_pdf(self, path: Path, pdf: Path) -> Path:
        """Power BI's own copy is temporary, so keep one. It goes when the file is taken off the list."""
        kept = self.folder / f"{self._id(path)}.pdf"
        _write(kept, pdf.read_bytes())
        self.set_pdf(path, kept)
        return kept

    def set_pdf(self, path: Path, pdf: Path) -> None:
        entries = self._entries()
        entries[self._id(path)]["pdf"] = str(pdf)
        _write(self._index, json.dumps(entries).encode())

    def load(self, path: Path, reread: bool = False) -> LoadedModel:
        path = Path(os.path.abspath(path))
        file_id = self._id(path)
        saved = self.folder / f"{file_id}.json"
        entries = self._entries()
        entry = entries.get(file_id, {})
        now = datetime.now().isoformat(timespec="seconds")
        try:
            stat = path.stat()
            state = [stat.st_mtime_ns, stat.st_size, VERSION]
        except OSError:
            state = None  # moved, or its drive isn't connected
        # a .pbip file doesn't change when the project next to it does, so those are always read
        fresh = entry.get("state") == state and path.suffix.lower() != ".pbip"
        model = None
        if (state is None or fresh) and not (reread and state):
            try:
                model = _MODEL.validate_json(saved.read_bytes())
            except (OSError, ValueError):
                model = None
        if state is None:
            if model is None:
                raise ValueError(f"{path.name} is not at {path.parent} any more. Open it from where it is now.")
            read = entry["read"][:16].replace("T", " ")
            model.warnings.insert(0, f"The file has been moved or renamed. This is what was read on {read}.")
        elif model is None:
            model = load_model_file(path)
            _write(saved, _MODEL.dump_json(model))
            entry |= {"path": str(path), "state": state, "read": now}
        entries[file_id] = {**entry, "opened": now}
        _write(self._index, json.dumps(entries).encode())
        return model
