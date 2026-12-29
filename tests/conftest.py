from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.connectors.registry import ConnectionRecord
from app.main import app
from app.store.database import Store, reset_store
from tests.fakes import MockConnector


@pytest.fixture(autouse=True)
def isolated_store(tmp_path, monkeypatch):
    """Every test gets its own SQLite database and upload/export folders."""
    monkeypatch.delenv("MEASURE_MAP_MEMORY_LIMIT_MB", raising=False)
    return reset_store(str(tmp_path / "data"))


def add_mock_connection(store: Store) -> str:
    """Register a connection backed by the fixture workspace (no network).
    The cached connector is the fake."""
    record = ConnectionRecord(id=store.next_id("CONN"), name="Fixture workspace", platform="pbix", workspace_id="WS001")
    store.connection_records[record.id] = record
    store._connectors[record.id] = MockConnector()
    return record.id


@pytest.fixture()
def mock_connection(isolated_store) -> str:
    return add_mock_connection(isolated_store)


@pytest.fixture()
def client() -> TestClient:
    """The app's own page on this computer: the only caller the API answers."""
    return TestClient(app, base_url="http://localhost", client=("127.0.0.1", 5000))
