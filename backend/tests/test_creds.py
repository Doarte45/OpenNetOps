from pathlib import Path

import pytest

from opennetops_backend.creds import Credential, CredentialStore, CredentialStoreError


def test_create_unlock_roundtrip(tmp_path: Path) -> None:
    path = tmp_path / "creds.enc"
    store = CredentialStore.create(path, "hunter2")
    store.put("lab-default", Credential(username="admin", password="pw"))

    reopened = CredentialStore.unlock(path, "hunter2")
    cred = reopened.get("lab-default")
    assert cred.username == "admin"
    assert cred.password == "pw"
    assert cred.enable_password is None


def test_wrong_password_rejected(tmp_path: Path) -> None:
    path = tmp_path / "creds.enc"
    CredentialStore.create(path, "right").put(
        "x", Credential(username="u", password="p")
    )
    with pytest.raises(CredentialStoreError):
        CredentialStore.unlock(path, "wrong")


def test_create_refuses_overwrite(tmp_path: Path) -> None:
    path = tmp_path / "creds.enc"
    CredentialStore.create(path, "p")
    with pytest.raises(CredentialStoreError):
        CredentialStore.create(path, "p")


def test_enable_password_round_trips(tmp_path: Path) -> None:
    path = tmp_path / "creds.enc"
    store = CredentialStore.create(path, "p")
    store.put(
        "ena", Credential(username="u", password="p", enable_password="secret-enable")
    )
    reopened = CredentialStore.unlock(path, "p")
    assert reopened.get("ena").enable_password == "secret-enable"


def test_delete_and_list(tmp_path: Path) -> None:
    path = tmp_path / "creds.enc"
    store = CredentialStore.create(path, "p")
    store.put("a", Credential(username="u", password="p"))
    store.put("b", Credential(username="u", password="p"))
    assert store.list_refs() == ["a", "b"]
    store.delete("a")
    assert store.list_refs() == ["b"]
