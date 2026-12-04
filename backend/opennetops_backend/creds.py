"""Encrypted credential store.

File format (after decryption) is JSON:
  { "<ref>": { "username": "...", "password": "...", "enable_password": "..."? }, ... }

The on-disk file is a Fernet token whose key is derived from the user's master
password via PBKDF2-HMAC-SHA256. The salt is stored alongside the ciphertext in
a small framing header so we can rederive without a separate metadata file.
"""

from __future__ import annotations

import base64
import json
import os
import struct
import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

MAGIC = b"ONOPS1"  # 6 bytes
SALT_LEN = 16
KDF_ITERATIONS = 600_000


class CredentialStoreError(Exception):
    pass


@dataclass(frozen=True)
class Credential:
    username: str
    password: str
    enable_password: Optional[str] = None


def _derive_key(password: str, salt: bytes) -> bytes:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=KDF_ITERATIONS,
    )
    return base64.urlsafe_b64encode(kdf.derive(password.encode("utf-8")))


def _pack(salt: bytes, token: bytes) -> bytes:
    # MAGIC | salt_len(u8) | salt | token
    return MAGIC + struct.pack("!B", len(salt)) + salt + token


def _unpack(blob: bytes) -> tuple[bytes, bytes]:
    if not blob.startswith(MAGIC):
        raise CredentialStoreError("not an opennetops credential file")
    rest = blob[len(MAGIC):]
    if len(rest) < 1:
        raise CredentialStoreError("truncated credential file")
    salt_len = rest[0]
    if len(rest) < 1 + salt_len:
        raise CredentialStoreError("truncated salt")
    salt = rest[1 : 1 + salt_len]
    token = rest[1 + salt_len :]
    return salt, token


class CredentialStore:
    """In-memory view of the decrypted credential file.

    Construct via `CredentialStore.unlock(path, password)` or
    `CredentialStore.create(path, password)`. Both run PBKDF2 (deliberately
    slow): call them off the event loop. The derived key is kept so later
    writes don't re-run the KDF; the master password itself is not kept.
    """

    def __init__(
        self,
        path: Path,
        key: bytes,
        salt: bytes,
        data: dict[str, dict],
        fernet: Any = None,
    ):
        from cryptography.fernet import Fernet

        self._path = path
        self._fernet = fernet if fernet is not None else Fernet(key)
        self._salt = salt
        self._data = data
        self._lock = threading.Lock()

    @classmethod
    def create(cls, path: Path, password: str) -> "CredentialStore":
        try:
            exists = path.exists()
        except (OSError, ValueError) as e:
            raise CredentialStoreError(f"cannot use credential file path {path}: {e}") from e
        if exists:
            raise CredentialStoreError(f"refusing to overwrite existing file: {path}")
        salt = os.urandom(SALT_LEN)
        store = cls(path, _derive_key(password, salt), salt, {})
        store._persist(store._data)
        return store

    @classmethod
    def unlock(cls, path: Path, password: str) -> "CredentialStore":
        from cryptography.fernet import Fernet, InvalidToken

        try:
            blob = path.read_bytes()
        except FileNotFoundError as e:
            raise CredentialStoreError(f"credential file not found: {path}") from e
        except (OSError, ValueError) as e:  # ValueError: e.g. a NUL in the path
            raise CredentialStoreError(
                f"cannot read credential file {path}: {getattr(e, 'strerror', None) or e}"
            ) from e
        salt, token = _unpack(blob)
        key = _derive_key(password, salt)
        fernet = Fernet(key)
        try:
            plaintext = fernet.decrypt(token)
        except InvalidToken as e:
            raise CredentialStoreError("invalid master password or corrupt file") from e
        try:
            data = json.loads(plaintext.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as e:
            raise CredentialStoreError("corrupt credential file (not valid JSON)") from e
        if not isinstance(data, dict):
            raise CredentialStoreError("credential file root must be an object")
        for ref, row in data.items():
            if not (
                isinstance(row, dict)
                and isinstance(row.get("username"), str)
                and isinstance(row.get("password"), str)
            ):
                raise CredentialStoreError(f"corrupt credential entry: {ref!r}")
        return cls(path, key, salt, data, fernet=fernet)

    def list_refs(self) -> list[str]:
        with self._lock:
            return sorted(self._data.keys())

    def get(self, ref: str) -> Credential:
        with self._lock:
            if ref not in self._data:
                raise KeyError(f"unknown credential ref: {ref}")
            row = self._data[ref]
        return Credential(
            username=row["username"],
            password=row["password"],
            enable_password=row.get("enable_password"),
        )

    def put(self, ref: str, cred: Credential) -> None:
        with self._lock:
            data = dict(self._data)
            data[ref] = {
                "username": cred.username,
                "password": cred.password,
                **({"enable_password": cred.enable_password} if cred.enable_password else {}),
            }
            # Only adopt the change once it is on disk.
            self._persist(data)
            self._data = data

    def delete(self, ref: str) -> None:
        with self._lock:
            data = dict(self._data)
            data.pop(ref, None)
            self._persist(data)
            self._data = data

    def _persist(self, data: dict[str, dict]) -> None:
        token = self._fernet.encrypt(json.dumps(data).encode("utf-8"))
        tmp = self._path.with_name(f"{self._path.name}.{uuid.uuid4().hex[:8]}.tmp")
        try:
            # Owner-only on POSIX (os.open's mode is ignored on Windows, where
            # the user profile's ACLs apply). chmod too, in case a stale .tmp
            # with wider permissions was left behind.
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(_pack(self._salt, token))
            if os.name == "posix":
                os.chmod(tmp, 0o600)
            os.replace(tmp, self._path)
        except OSError as e:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise CredentialStoreError(
                f"cannot write credential file {self._path}: {e.strerror or e}"
            ) from e
