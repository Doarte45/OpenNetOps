"""Opening the Vault file named in POST /creds/unlock.

Electron main only sends paths the user picked in a native dialog (or that it
remembered from an earlier unlock); these checks are defense in depth behind
that: the path must be absolute and local, and creating a Vault creates the
file only, never folders.
"""

from __future__ import annotations

from pathlib import Path

from .creds import CredentialStore, CredentialStoreError


def vault_path(raw: str) -> Path:
    r"""The checked path, or CredentialStoreError.

    A UNC / network path (\\host\share\..., or the //host/... and
    \\?\UNC\... spellings) would make Windows connect, and authenticate, to
    that host.
    """
    if "\x00" in raw:
        raise CredentialStoreError("credential file path contains a NUL byte")
    if raw[:2] in ("\\\\", "//", "\\/", "/\\"):
        raise CredentialStoreError("credential file must be on a local drive, not a network path")
    path = Path(raw)
    if not path.is_absolute():
        raise CredentialStoreError(f"credential file path must be absolute: {raw}")
    return path


def open_vault(raw: str, password: str, create_if_missing: bool) -> CredentialStore:
    """Unlock the Vault at `raw`, or create it there when missing and asked to.
    Blocking (PBKDF2 plus file I/O): call it off the event loop."""
    path = vault_path(raw)
    try:
        exists = path.exists()
        parent_is_dir = path.parent.is_dir()
    except (OSError, ValueError) as e:  # unreadable parent, too long
        raise CredentialStoreError(f"cannot use credential file path {path}: {e}") from e
    if not exists and create_if_missing:
        # The save dialog only offers folders that exist (main creates the
        # default one before showing it), so first-run creation never needs one.
        if not parent_is_dir:
            raise CredentialStoreError(f"folder {path.parent} does not exist")
        return CredentialStore.create(path, password)
    return CredentialStore.unlock(path, password)
