"""API-level tests for the credential CRUD endpoints."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main
from opennetops_backend.creds import CredentialStore

TOKEN = "test-sidecar-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
CONTROL_TOKEN = "test-control-token"
CONTROL = {"Authorization": f"Bearer {CONTROL_TOKEN}"}


@pytest.fixture
def client(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    store_path = tmp_path / "creds.enc"
    store = CredentialStore.create(store_path, "pw")
    monkeypatch.setattr(main, "_CREDS", store)
    main._rewire_executor()
    return TestClient(main.app)


def test_auth_required(client: TestClient) -> None:
    assert client.get("/creds").status_code == 401
    assert client.post("/creds", json={"ref": "x", "username": "u", "password": "p"}).status_code == 401
    assert client.put("/creds/x", json={"username": "u"}).status_code == 401
    assert client.delete("/creds/x").status_code == 401


def test_crud_roundtrip(client: TestClient) -> None:
    # list starts empty
    r = client.get("/creds", headers=AUTH)
    assert r.status_code == 200
    assert r.json() == {"refs": []}

    # create
    r = client.post(
        "/creds",
        headers=AUTH,
        json={"ref": "lab", "username": "admin", "password": "secret"},
    )
    assert r.status_code == 200
    refs = r.json()["refs"]
    assert refs == [{"ref": "lab", "username": "admin", "has_enable_password": False}]

    # create with enable password
    r = client.post(
        "/creds",
        headers=AUTH,
        json={
            "ref": "core",
            "username": "neteng",
            "password": "p",
            "enable_password": "enable!",
        },
    )
    assert r.status_code == 200
    refs = {row["ref"]: row for row in r.json()["refs"]}
    assert refs["core"]["has_enable_password"] is True

    # update username only — password and enable_password preserved
    r = client.put("/creds/core", headers=AUTH, json={"username": "renamed"})
    assert r.status_code == 200
    assert main._CREDS.get("core").username == "renamed"
    assert main._CREDS.get("core").password == "p"
    assert main._CREDS.get("core").enable_password == "enable!"

    # clear enable password explicitly
    r = client.put(
        "/creds/core",
        headers=AUTH,
        json={"clear_enable_password": True},
    )
    assert r.status_code == 200
    assert main._CREDS.get("core").enable_password is None

    # delete
    r = client.delete("/creds/lab", headers=AUTH)
    assert r.status_code == 200
    assert [row["ref"] for row in r.json()["refs"]] == ["core"]


def test_create_duplicate_rejected(client: TestClient) -> None:
    body = {"ref": "dup", "username": "u", "password": "p"}
    assert client.post("/creds", headers=AUTH, json=body).status_code == 200
    r = client.post("/creds", headers=AUTH, json=body)
    assert r.status_code == 409


def test_update_missing_is_404(client: TestClient) -> None:
    r = client.put("/creds/nope", headers=AUTH, json={"username": "u"})
    assert r.status_code == 404


def test_delete_missing_is_404(client: TestClient) -> None:
    r = client.delete("/creds/nope", headers=AUTH)
    assert r.status_code == 404


def test_passwords_never_in_responses(client: TestClient) -> None:
    client.post(
        "/creds",
        headers=AUTH,
        json={
            "ref": "lab",
            "username": "admin",
            "password": "super-secret-pw",
            "enable_password": "super-secret-enable",
        },
    )
    body = client.get("/creds", headers=AUTH).text
    assert "super-secret-pw" not in body
    assert "super-secret-enable" not in body


def test_503_when_store_locked(monkeypatch) -> None:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_CREDS", None)
    c = TestClient(main.app)
    assert c.get("/creds", headers=AUTH).status_code == 503


def test_unlock_missing_or_corrupt_file_is_400(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_CONTROL_TOKEN", CONTROL_TOKEN)
    monkeypatch.setattr(main, "_CREDS", None)
    c = TestClient(main.app)
    r = c.post("/creds/unlock", headers=CONTROL, json={"path": str(tmp_path / "nope.enc"), "password": "p"})
    assert r.status_code == 400
    assert "not found" in r.json()["detail"]
    bad = tmp_path / "bad.enc"
    bad.write_bytes(b"garbage")
    r = c.post("/creds/unlock", headers=CONTROL, json={"path": str(bad), "password": "p"})
    assert r.status_code == 400
    r = c.post("/creds/unlock", headers=CONTROL, json={"path": str(tmp_path), "password": "p"})
    assert r.status_code == 400


def test_unlock_keeps_the_executor(tmp_path: Path, monkeypatch) -> None:
    """Unlocking swaps creds into the existing executor instead of replacing
    it (which would drop per-device locks held by running sessions)."""
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_CONTROL_TOKEN", CONTROL_TOKEN)
    monkeypatch.setattr(main, "_CREDS", None)
    # Restored afterwards, like _CREDS.
    monkeypatch.setattr(main._EXECUTOR, "_creds", main._EXECUTOR._creds)
    before = main._EXECUTOR
    c = TestClient(main.app)
    r = c.post(
        "/creds/unlock",
        headers=CONTROL,
        json={"path": str(tmp_path / "c.enc"), "password": "p", "create_if_missing": True},
    )
    assert r.status_code == 200
    assert main._EXECUTOR is before
    assert main._EXECUTOR._creds is main._CREDS
    r = c.post("/creds", headers=AUTH, json={"ref": "lab", "username": "u", "password": "p"})
    assert r.status_code == 200
    assert main._EXECUTOR is before


def test_store_write_failure_is_500_and_keeps_state(tmp_path: Path, monkeypatch) -> None:
    import shutil

    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    sub = tmp_path / "sub"
    sub.mkdir()
    store = CredentialStore.create(sub / "creds.enc", "pw")
    monkeypatch.setattr(main, "_CREDS", store)
    c = TestClient(main.app)
    shutil.rmtree(sub)
    r = c.post("/creds", headers=AUTH, json={"ref": "lab", "username": "u", "password": "p"})
    assert r.status_code == 500
    assert "cannot write" in r.json()["detail"]
    assert c.get("/creds", headers=AUTH).json() == {"refs": []}


def test_unlock_create_in_unusable_folder_is_400(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_CONTROL_TOKEN", CONTROL_TOKEN)
    monkeypatch.setattr(main, "_CREDS", None)
    blocker = tmp_path / "file"
    blocker.write_text("x")  # a file where the folder should be
    c = TestClient(main.app)
    r = c.post(
        "/creds/unlock",
        headers=CONTROL,
        json={"path": str(blocker / "sub" / "c.enc"), "password": "p", "create_if_missing": True},
    )
    assert r.status_code == 400
    r = c.post("/creds/unlock", headers=CONTROL, json={"path": "bad\x00path.enc", "password": "p"})
    assert r.status_code == 400
