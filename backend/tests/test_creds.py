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


def test_store_does_not_keep_master_password(tmp_path: Path) -> None:
    store = CredentialStore.create(tmp_path / "creds.enc", "hunter2")
    assert "hunter2" not in repr(vars(store))


def test_writes_reuse_the_derived_key(tmp_path: Path, monkeypatch) -> None:
    from opennetops_backend import creds as creds_mod

    store = CredentialStore.create(tmp_path / "creds.enc", "p")
    calls = []
    real = creds_mod._derive_key
    monkeypatch.setattr(creds_mod, "_derive_key", lambda *a: calls.append(a) or real(*a))
    store.put("a", Credential(username="u", password="p"))
    store.delete("a")
    assert calls == []
    assert CredentialStore.unlock(tmp_path / "creds.enc", "p").list_refs() == []


def test_unlock_missing_file_is_store_error(tmp_path: Path) -> None:
    with pytest.raises(CredentialStoreError, match="not found"):
        CredentialStore.unlock(tmp_path / "nope.enc", "p")


def test_unlock_directory_is_store_error(tmp_path: Path) -> None:
    with pytest.raises(CredentialStoreError):
        CredentialStore.unlock(tmp_path, "p")


def test_unlock_corrupt_payload_is_store_error(tmp_path: Path) -> None:
    import os

    from cryptography.fernet import Fernet

    from opennetops_backend import creds as creds_mod

    path = tmp_path / "creds.enc"
    salt = os.urandom(creds_mod.SALT_LEN)
    key = creds_mod._derive_key("p", salt)
    for payload in (b"\xff\xfe not utf8", b"{not json", b'{"x": "not a row"}'):
        path.write_bytes(creds_mod._pack(salt, Fernet(key).encrypt(payload)))
        with pytest.raises(CredentialStoreError):
            CredentialStore.unlock(path, "p")
    path.write_bytes(b"garbage")
    with pytest.raises(CredentialStoreError):
        CredentialStore.unlock(path, "p")


@pytest.mark.skipif(__import__("os").name != "posix", reason="POSIX permissions")
def test_credential_file_is_owner_only(tmp_path: Path) -> None:
    import os
    import stat

    path = tmp_path / "creds.enc"
    store = CredentialStore.create(path, "p")
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    os.chmod(path, 0o644)
    store.put("a", Credential(username="u", password="p"))
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600


def test_failed_write_leaves_memory_unchanged(tmp_path: Path) -> None:
    sub = tmp_path / "sub"
    sub.mkdir()
    store = CredentialStore.create(sub / "creds.enc", "p")
    store.put("a", Credential(username="u", password="p"))
    import shutil

    shutil.rmtree(sub)  # the folder is gone: the next write fails
    with pytest.raises(CredentialStoreError, match="cannot write"):
        store.put("b", Credential(username="u", password="p"))
    assert store.list_refs() == ["a"]
