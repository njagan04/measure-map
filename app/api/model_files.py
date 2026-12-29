"""
Understanding a Power BI file: upload it, then read its documentation,
health check, measure explanations, table data and lineage.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from app import local
from app.connectors.base import CapabilityError
from app.engine.datasets import rows_from_query_result
from app.engine.dax_explain import category, explain
from app.services import recon_service
from app.store.database import Store, get_store

router = APIRouter(tags=["power bi files"])


@router.post("/model-files")
def upload_model_file(file: UploadFile = File(...), store: Store = Depends(get_store)) -> dict[str, Any]:
    """Upload a .pbix / .pbit / .bim / zipped PBIP and get back a connection
    whose model, report and lineage are ready to explore. (Plain def: the
    file is streamed to disk and parsed in a worker thread.)"""
    return _open(store, recon_service.save_model_upload(store, file.filename or "model.pbix", file.file))


class OpenLocalModel(BaseModel):
    path: str | None = Field(None, max_length=4096)  # none: ask with a file dialog on this computer


@router.post("/model-files/open")
def open_local_model(req: OpenLocalModel, store: Store = Depends(get_store)) -> dict[str, Any] | None:
    """Open a Power BI file where it is, without copying it.
    Returns null when the person closes the file dialog."""
    if req.path and local.is_network_path(req.path):
        raise HTTPException(400, "Network paths can only be opened with the file dialog.")
    path = req.path or local.pick_model_file()
    return _open(store, recon_service.link_model_file(store, path)) if path else None


def _open(store: Store, record) -> dict[str, Any]:
    connection_id = None
    try:
        connection_id, warnings = recon_service.open_model_file(store, record)
        overview = store.overview(connection_id)
    except Exception:
        if connection_id:
            store.remove_connection(connection_id)
        recon_service.delete_file(store, record.file_id, force=True)
        raise
    return {
        "connection_id": connection_id,
        "file_id": record.file_id,
        "name": overview["name"],
        "counts": overview["counts"],
        "warnings": warnings + overview["warnings"],
    }


@router.delete("/model-files/{connection_id}")
def delete_model(connection_id: str, store: Store = Depends(get_store)) -> dict[str, str]:
    """Remove an opened dashboard and everything made from it. A file opened in place stays where it is."""
    record = store.connection_records[connection_id]
    if record.platform not in ("pbix", "pbip"):
        raise HTTPException(400, f"{connection_id} isn't a Power BI model — delete it on the Sources page.")
    recon_service.delete_connection(store, connection_id)
    return {"deleted": connection_id}


@router.get("/connections/{connection_id}/overview")
def model_overview(connection_id: str, store: Store = Depends(get_store)) -> dict[str, Any]:
    """Documentation + health check of the connection's semantic model and report."""
    return store.overview(connection_id)


@router.get("/connections/{connection_id}/table-data")
def table_data(
    connection_id: str, table: str, limit: int = Query(100, ge=1, le=10_000), store: Store = Depends(get_store)
) -> dict[str, Any]:
    connector = store.connector(connection_id)
    if not hasattr(connector, "get_table_data"):
        raise CapabilityError("This connection can't read table data directly.")
    columns, rows = rows_from_query_result(connector.get_table_data(table, limit=limit))
    return {"table": table, "columns": columns, "rows": rows}


@router.post("/dax/explain")
def explain_dax(body: dict[str, str]) -> dict[str, str]:
    expression = body.get("expression", "")
    if not expression.strip():
        raise HTTPException(400, "expression is required")
    return {"explanation": explain(expression), "category": category(expression)}


@router.get("/model-files")
def list_model_connections(store: Store = Depends(get_store)) -> list[dict[str, str | None]]:
    out = []
    files = {f.file_id: f for f in store.files.values()}
    for c in store.connection_records.values():
        if c.platform in ("pbix", "pbip"):
            f = files.get(c.file_ids[0]) if c.file_ids else None
            out.append(
                {
                    "connection_id": c.id,
                    "name": c.name,
                    "platform": c.platform,
                    "file_name": f.name if f else None,
                    "last_synced_at": c.last_synced_at,
                }
            )
    return out
