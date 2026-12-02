"""API-level tests for the credential CRUD endpoints."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main
from opennetops_backend.creds import CredentialStore

TOKEN = "test-sidecar-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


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


def test_unknown_ref_is_404(client: TestClient) -> None:
    assert client.put("/creds/nope", headers=AUTH, json={"username": "u"}).status_code == 404
    assert client.delete("/creds/nope", headers=AUTH).status_code == 404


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
