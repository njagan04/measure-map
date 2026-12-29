"""
One place that knows how to build a connector from a saved connection.
Adding a platform = add a branch here + a connector class; nothing in
app/engine or app/api changes (Section 33).
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field

from app.connectors.base import BIConnector
from app.connectors.files import ExportFile, FileExportConnector
from app.connectors.model_file import ModelFileConnector
from app.connectors.pbip import PbipConnector
from app.models.graph import utcnow

Platform = Literal["pbix", "pbip", "files"]

PLATFORMS = [
    {
        "id": "pbix",
        "name": "Power BI file (.pbix / .pbit / .bim / PBIP zip)",
        "description": "Upload the report file itself. The semantic model, Power Query sources, pages and visuals are read "
        "straight from it — no exports, no credentials.",
        "fields": ["model_file"],
    },
    {
        "id": "files",
        "name": "Exported files (any BI tool)",
        "description": "Upload Excel/CSV exports from Power BI, Tableau, Qlik, Looker, SSRS… Each tab is a page.",
        "fields": ["file_ids", "source_platform"],
    },
    {
        "id": "pbip",
        "name": "Power BI project (PBIP folder)",
        "description": "Offline: full lineage and impact from a PBIP/TMDL folder, nothing to sign in to.",
        "fields": ["pbip_dir"],
    },
]


class ConnectionRecord(BaseModel):
    """What a dashboard, project folder or set of exported files was opened from."""

    id: str
    name: str
    platform: Platform
    workspace_id: str | None = None
    pbip_dir: str | None = None
    file_ids: list[str] = Field(default_factory=list)
    source_platform: str = "generic"
    synced_workspaces: list[str] = Field(default_factory=list)
    last_synced_at: str | None = None
    read_attempts: int = 0  # Power BI files: reads started without a snapshot saved (crash guard)
    created_at: str = Field(default_factory=lambda: utcnow().isoformat())

    @property
    def mode(self) -> str:
        return "file"


def build_connector(
    record: ConnectionRecord,
    resolve_file: Callable[[str], tuple[str, Path]],
    snapshot: dict | None = None,
) -> BIConnector:
    if record.platform == "pbix":
        if not record.file_ids:
            raise ValueError("No Power BI file attached to this connection — upload it on the Power BI models page.")
        file_id = record.file_ids[0]
        if snapshot is not None:
            # what was read from the file is saved: no need to fetch or re-read the file itself
            return ModelFileConnector(
                None,
                display_name=f"{record.name}.pbix",
                snapshot=snapshot,
                file_resolver=lambda: resolve_file(file_id)[1],
            )
        name, path = resolve_file(file_id)
        return ModelFileConnector(path, display_name=name)
    if record.platform == "files":
        files = []
        for file_id in record.file_ids:
            name, path = resolve_file(file_id)
            files.append(ExportFile(file_id=file_id, name=name, path=path))
        return FileExportConnector(files, source_platform=record.source_platform)
    if record.platform == "pbip":
        if not record.pbip_dir:
            raise ValueError("pbip_dir is required for a PBIP connection")
        return PbipConnector(Path(record.pbip_dir))
    raise ValueError(f"Unknown platform '{record.platform}'")
