"""POST /creds/unlock: only Electron main (control token) may pick the Vault
file, and the path must be an absolute, local one."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main, vault_file
from opennetops_backend.creds import CredentialStore, CredentialStoreError

TOKEN = "test-sidecar-token"
CONTROL_TOKEN = "test-control-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
CONTROL = {"Authorization": f"Bearer {CONTROL_TOKEN}"}


@pytest.fixture
def client(monkeypatch) -> TestClient:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    monkeypatch.setattr(main, "_CONTROL_TOKEN", CONTROL_TOKEN)
    monkeypatch.setattr(main, "_CREDS", None)
    monkeypatch.setattr(main._EXECUTOR, "_creds", main._EXECUTOR._creds)
    return TestClient(main.app)


def _unlock(c: TestClient, path: str, headers=CONTROL, create: bool = False):
    return c.post(
        "/creds/unlock",
        headers=headers,
        json={"path": path, "password": "p", "create_if_missing": create},
    )


def test_session_token_cannot_unlock(client: TestClient, tmp_path: Path) -> None:
    """The renderer holds the session token; it must not be able to choose
    the Vault file (read it, or create one anywhere)."""
    target = tmp_path / "c.enc"
    r = _unlock(client, str(target), headers=AUTH, create=True)
    assert r.status_code == 401
    assert not target.exists()
    assert _unlock(client, str(target), headers={}, create=True).status_code == 401
    assert main._CREDS is None


def test_no_control_token_configured_refuses(client: TestClient, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setattr(main, "_CONTROL_TOKEN", "")
    r = _unlock(client, str(tmp_path / "c.enc"), headers={"Authorization": "Bearer "}, create=True)
    assert r.status_code == 401


def test_control_token_creates_and_unlocks(client: TestClient, tmp_path: Path) -> None:
    target = tmp_path / "c.enc"
    assert _unlock(client, str(target), create=True).status_code == 200
    assert target.exists()
    assert _unlock(client, str(target)).json() == {"refs": []}


def test_control_token_is_not_a_session_token(client: TestClient) -> None:
    assert client.get("/creds", headers=CONTROL).status_code == 401


@pytest.mark.parametrize(
    "raw",
    [
        r"\\attacker\share\creds.enc",
        "//attacker/share/creds.enc",
        r"\\?\UNC\attacker\share\creds.enc",
        r"\\.\pipe\x",
        r"\/attacker/share/creds.enc",
    ],
)
def test_network_paths_are_refused(client: TestClient, raw: str) -> None:
    r = _unlock(client, raw, create=True)
    assert r.status_code == 400
    assert "network" in r.json()["detail"]
    with pytest.raises(CredentialStoreError):
        vault_file.vault_path(raw)


@pytest.mark.parametrize("raw", ["creds.enc", "./creds.enc", "sub/creds.enc", ""])
def test_relative_paths_are_refused(client: TestClient, raw: str) -> None:
    r = _unlock(client, raw, create=True)
    assert r.status_code == 400
    assert "absolute" in r.json()["detail"]


def test_create_does_not_make_missing_folders(client: TestClient, tmp_path: Path) -> None:
    target = tmp_path / "new" / "deeper" / "c.enc"
    r = _unlock(client, str(target), create=True)
    assert r.status_code == 400
    assert "does not exist" in r.json()["detail"]
    assert not (tmp_path / "new").exists()


def test_existing_file_unlocks_without_create(client: TestClient, tmp_path: Path) -> None:
    target = tmp_path / "c.enc"
    CredentialStore.create(target, "p")
    assert _unlock(client, str(target)).status_code == 200


def test_announce_line_carries_both_tokens(monkeypatch, capsys) -> None:
    monkeypatch.setattr(sys, "argv", ["sidecar", "--port", "1"])
    monkeypatch.delenv("OPENNETOPS_TOKEN", raising=False)
    monkeypatch.delenv("OPENNETOPS_CONTROL_TOKEN", raising=False)
    monkeypatch.setattr(main.uvicorn, "run", lambda *a, **k: None)
    monkeypatch.setattr(main, "_TOKEN", "")
    monkeypatch.setattr(main, "_CONTROL_TOKEN", "")
    main.run()
    info = json.loads(capsys.readouterr().out.strip())
    assert info["token"] and info["control_token"]
    assert info["token"] != info["control_token"]
    assert main._CONTROL_TOKEN == info["control_token"]
