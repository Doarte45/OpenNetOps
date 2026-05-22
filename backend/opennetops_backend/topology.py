"""In-memory topology cache.

The renderer (Electron app) pushes the current `.onops` document to the sidecar
via POST /topology whenever a file is loaded or saved. The executor looks up
devices by name from this cache to resolve vendor / mgmt_ip / credential_ref
without the agent ever seeing those values.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any, Optional


@dataclass(frozen=True)
class Device:
    name: str
    vendor: str
    mgmt_ip: str
    mgmt_port: int
    credential_ref: str
    tags: tuple[str, ...] = ()


class TopologyStore:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._devices: dict[str, Device] = {}
        self._raw: dict[str, Any] = {}

    def load(self, document: dict[str, Any]) -> int:
        """Replace the cached topology. Returns the number of indexed devices."""
        devices: dict[str, Device] = {}
        nodes = (document.get("topology") or {}).get("nodes") or []
        for node in nodes:
            netops = node.get("netops")
            if not netops:
                continue  # node is on the canvas but not yet configured for ops
            name = node.get("name")
            if not name:
                continue
            # credential_ref is required for real devices but optional for the
            # fake simulator (which never authenticates against anything).
            vendor = netops["vendor"]
            credential_ref = netops.get("credential_ref", "")
            if not credential_ref and vendor != "fake":
                continue
            devices[name] = Device(
                name=name,
                vendor=vendor,
                mgmt_ip=netops.get("mgmt_ip", ""),
                mgmt_port=int(netops.get("mgmt_port", 22)),
                credential_ref=credential_ref,
                tags=tuple(netops.get("tags") or ()),
            )
        with self._lock:
            self._raw = document
            self._devices = devices
        return len(devices)

    def get(self, name: str) -> Device:
        with self._lock:
            if name not in self._devices:
                raise KeyError(f"unknown device: {name}")
            return self._devices[name]

    def list(self) -> list[Device]:
        with self._lock:
            return list(self._devices.values())

    def raw(self) -> dict[str, Any]:
        with self._lock:
            return self._raw
