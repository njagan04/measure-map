"""
Measure Map: the API behind the web app, for one person on their own computer.

Run both:  npm run dev   (in web/)
Web app:   http://localhost:3000/
API docs:  http://localhost:8000/docs
"""

from __future__ import annotations

import logging

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse

from app.api import (
    connections,
    datasets,
    exports,
    files,
    investigations,
    model_files,
    recon,
    reconciliations,
    semantic,
    snapshots,
)
from app.connectors.base import CapabilityError, ConnectorError
from app.errors import NotFoundError
from app.local import require_local
from app.sources.files import FileReadError
from app.store.database import Store, get_store

log = logging.getLogger("measure_map")
WEB_URL = "http://localhost:3000"


app = FastAPI(
    title="Measure Map",
    version="0.1.0",
    description=(
        "Understand a Power BI file on your own computer: lineage, impact and health check. "
        "Reconcile its numbers against Excel and explain the differences."
    ),
)


class _ErrorsAsJson:
    """Unexpected errors become a JSON 500 *inside* the CORS layer, so the
    browser can read them. (Starlette's own last-resort handler sits outside
    CORS: its bare 500 has no CORS headers and the web app could only say
    "can't reach the API", hiding the real reason.)"""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        started = False

        async def send_wrapper(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:  # noqa: BLE001
            log.exception("Unhandled error on %s %s", scope.get("method"), scope.get("path"))
            if started:
                raise
            await JSONResponse(status_code=500, content={"detail": f"Server error: {type(exc).__name__}: {exc}"})(
                scope, receive, send
            )


# order matters: added first = inner, so errors are caught before CORS adds its headers
app.add_middleware(_ErrorsAsJson)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[WEB_URL, "http://127.0.0.1:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)


# ------------------------------------------------------------ error mapping
@app.exception_handler(KeyError)
async def _not_found(request: Request, exc: KeyError) -> JSONResponse:
    message = str(exc.args[0]) if exc.args else "not found"
    if isinstance(exc, NotFoundError) or message.endswith("not found"):
        return JSONResponse(status_code=404, content={"detail": message})
    # a bare KeyError is a bug, not a missing object: log it and say so
    log.error("Unhandled KeyError on %s %s", request.method, request.url.path, exc_info=exc)
    return JSONResponse(
        status_code=500, content={"detail": f"Internal error (missing key {message!r}) — see the server log."}
    )


@app.exception_handler(FileNotFoundError)
async def _missing_path(_: Request, exc: FileNotFoundError) -> JSONResponse:
    # e.g. a PBIP folder that was moved or deleted after the connection was created
    return JSONResponse(status_code=404, content={"detail": str(exc)})


@app.exception_handler(CapabilityError)
async def _unsupported(_: Request, exc: CapabilityError) -> JSONResponse:
    return JSONResponse(status_code=501, content={"detail": str(exc)})


@app.exception_handler(NotImplementedError)
async def _not_implemented(_: Request, exc: NotImplementedError) -> JSONResponse:
    return JSONResponse(status_code=501, content={"detail": str(exc)})


@app.exception_handler(ConnectorError)
async def _connector_failed(_: Request, exc: ConnectorError) -> JSONResponse:
    return JSONResponse(status_code=502, content={"detail": str(exc)})


@app.exception_handler(FileReadError)
async def _bad_file(_: Request, exc: FileReadError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc)})


@app.exception_handler(RuntimeError)
async def _misconfigured(request: Request, exc: RuntimeError) -> JSONResponse:
    log.error("Server error on %s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(status_code=500, content={"detail": str(exc)})


@app.exception_handler(ValueError)
async def _bad_input(_: Request, exc: ValueError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc)})


# this computer only: the API reads files by path, so nothing else may call it
for module in (
    model_files,
    connections,
    semantic,
    files,
    datasets,
    recon,
    snapshots,
    reconciliations,
    investigations,
    exports,
):
    app.include_router(module.router, dependencies=[Depends(require_local)])


@app.get("/health", tags=["meta"])
def health() -> dict:
    return {"status": "ok"}


@app.get("/stats", tags=["meta"], dependencies=[Depends(require_local)])
def stats(store: Store = Depends(get_store)) -> dict:
    runs = store.data_reconciliations.values()
    invs = store.investigations.values()
    open_statuses = {"OPEN", "INVESTIGATING"}
    return {
        "connections": len(store.connection_records),
        "files": len(store.files),
        "datasets": len(store.datasets),
        "templates": len(store.definitions),
        "reconciliations": len(runs),
        "reconciliations_with_differences": sum(1 for r in runs if r.status != "MATCHED"),
        "average_match_rate_pct": round(sum(r.summary.match_rate_pct for r in runs) / len(runs), 2) if runs else None,
        "rows_compared": sum(r.summary.total_keys for r in runs),
        "investigations": len(invs),
        "open_investigations": sum(1 for i in invs if i.status.value in open_statuses),
        "recent_runs": [
            {
                "reconciliation_id": r.reconciliation_id,
                "name": r.name,
                "status": r.status,
                "match_rate_pct": r.summary.match_rate_pct,
                "created_at": r.created_at,
                "difference": r.value_summaries[0].difference if r.value_summaries else None,
            }
            for r in runs[:8]
        ],
    }


@app.get("/", include_in_schema=False)
def web_app() -> RedirectResponse:
    return RedirectResponse(WEB_URL)
