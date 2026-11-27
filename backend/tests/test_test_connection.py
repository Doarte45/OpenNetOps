"""API-level tests for /test_connection timeout behavior.

The probe goes through `executor._connect_handler()`, so patching
`executor.ConnectHandler` works the same way as in test_executor.py.
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from opennetops_backend import executor as ex_mod
from opennetops_backend import main
from opennetops_backend.creds import Credential, CredentialStore

TOKEN = "test-sidecar-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


class RecordingConn:
    instances: list["RecordingConn"] = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        RecordingConn.instances.append(self)

    def disconnect(self):
        pass


@pytest.fixture
def client(tmp_path: Path, monkeypatch):
    RecordingConn.instances.clear()
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    store = CredentialStore.create(tmp_path / "creds.enc", "pw")
    store.put("lab", Credential(username="admin", password="pw"))
    monkeypatch.setattr(main, "_CREDS", store)
    main._TOPOLOGY.load(
        {
            "topology": {
                "nodes": [
                    {
                        "name": "R1",
                        "netops": {
                            "vendor": "cisco_ios",
                            "mgmt_ip": "10.0.0.1",
                            "credential_ref": "lab",
                        },
                    }
                ]
            }
        }
    )
    # A fresh executor per test: a timed-out probe keeps its device lock
    # until the worker thread ends, which may be after this test's loop.
    monkeypatch.setattr(main, "_EXECUTOR", ex_mod.Executor(main._TOPOLOGY, store))
    return TestClient(main.app)


def test_probe_passes_conn_timeout(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(ex_mod, "ConnectHandler", RecordingConn)
    r = client.post("/test_connection", headers=AUTH, json={"device": "R1"})
    assert r.status_code == 200
    assert r.json()["ok"] is True
    [conn] = RecordingConn.instances
    assert conn.kwargs["conn_timeout"] == ex_mod.DEFAULT_CONN_TIMEOUT
    assert conn.kwargs["host"] == "10.0.0.1"


async def test_hung_probe_times_out(client: TestClient, monkeypatch) -> None:
    # Uses ASGITransport on this test's own asyncio loop instead of the sync
    # TestClient: TestClient's blocking portal delays cancellation of the
    # hung to_thread worker, which would mask the prompt-return behavior a
    # real (uvicorn) loop has. `client` is still requested for its setup.
    class HangingConn(RecordingConn):
        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            time.sleep(1.0)  # far past the tiny backstop below

    monkeypatch.setattr(ex_mod, "ConnectHandler", HangingConn)
    monkeypatch.setattr(main, "TEST_CONNECTION_TIMEOUT", 0.1)
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as ac:
        started = time.monotonic()
        r = await ac.post("/test_connection", headers=AUTH, json={"device": "R1"})
        elapsed = time.monotonic() - started
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is False
    assert "timed out" in body["error"]
    assert elapsed < 0.9  # returned before the hung thread's sleep finished


def test_locked_store_reports_instead_of_503(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(main, "_CREDS", None)
    r = client.post("/test_connection", headers=AUTH, json={"device": "R1"})
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is False
    assert "not unlocked" in body["error"]


def test_console_login_os_without_credential_fails_fast(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(ex_mod, "ConnectHandler", RecordingConn)
    main._TOPOLOGY.load(
        {
            "topology": {
                "nodes": [
                    {
                        "name": "C1",
                        "netops": {
                            "vendor": "vyos",
                            "transport": "console",
                            "console_host": "10.0.0.5",
                            "console_port": 5000,
                        },
                    }
                ]
            }
        }
    )
    r = client.post("/test_connection", headers=AUTH, json={"device": "C1"})
    body = r.json()
    assert body["ok"] is False
    assert "no credential assigned" in body["error"]
    assert RecordingConn.instances == []  # never connected


async def test_probe_waits_for_the_device_lock(client: TestClient, monkeypatch) -> None:
    """A probe must not open a session while a batch holds the device."""
    monkeypatch.setattr(ex_mod, "ConnectHandler", RecordingConn)
    lock = main._EXECUTOR._lock_for("R1")
    await lock.acquire()
    transport = httpx.ASGITransport(app=main.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as ac:
        probe = asyncio.ensure_future(
            ac.post("/test_connection", headers=AUTH, json={"device": "R1"})
        )
        await asyncio.sleep(0.1)
        assert not probe.done()
        assert RecordingConn.instances == []
        lock.release()
        r = await probe
    assert r.json()["ok"] is True
    assert len(RecordingConn.instances) == 1
