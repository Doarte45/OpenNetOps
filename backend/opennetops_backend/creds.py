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
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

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
    `CredentialStore.create(path, password)`.
    """

    def __init__(self, path: Path, password: str, salt: bytes, data: dict[str, dict]):
        self._path = path
        self._password = password
        self._salt = salt
        self._data = data

    @classmethod
    def create(cls, path: Path, password: str) -> "CredentialStore":
        if path.exists():
            raise CredentialStoreError(f"refusing to overwrite existing file: {path}")
        salt = os.urandom(SALT_LEN)
        store = cls(path, password, salt, {})
        store._persist()
        return store

    @classmethod
    def unlock(cls, path: Path, password: str) -> "CredentialStore":
        blob = path.read_bytes()
        salt, token = _unpack(blob)
        key = _derive_key(password, salt)
        try:
            plaintext = Fernet(key).decrypt(token)
        except InvalidToken as e:
            raise CredentialStoreError("invalid master password or corrupt file") from e
        data = json.loads(plaintext.decode("utf-8"))
        if not isinstance(data, dict):
            raise CredentialStoreError("credential file root must be an object")
        return cls(path, password, salt, data)

    def list_refs(self) -> list[str]:
        return sorted(self._data.keys())

    def get(self, ref: str) -> Credential:
        if ref not in self._data:
            raise KeyError(f"unknown credential ref: {ref}")
        row = self._data[ref]
        return Credential(
            username=row["username"],
            password=row["password"],
            enable_password=row.get("enable_password"),
        )

    def put(self, ref: str, cred: Credential) -> None:
        self._data[ref] = {
            "username": cred.username,
            "password": cred.password,
            **({"enable_password": cred.enable_password} if cred.enable_password else {}),
        }
        self._persist()

    def delete(self, ref: str) -> None:
        self._data.pop(ref, None)
        self._persist()

    def _persist(self) -> None:
        key = _derive_key(self._password, self._salt)
        token = Fernet(key).encrypt(json.dumps(self._data).encode("utf-8"))
        tmp = self._path.with_suffix(self._path.suffix + ".tmp")
        tmp.write_bytes(_pack(self._salt, token))
        os.replace(tmp, self._path)
