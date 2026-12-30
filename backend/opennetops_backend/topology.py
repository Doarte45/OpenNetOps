"""In-memory topology cache.

The renderer (Electron app) pushes the current `.onops` document to the sidecar
via POST /topology whenever a file is loaded or saved. The executor looks up
devices by name from this cache to resolve vendor / mgmt_ip / credential_ref
without the agent ever seeing those values.

The loader validates the incoming document with Pydantic and returns a list of
structured warnings (duplicate names, missing credentials, unknown vendors,
malformed ports, …) instead of silently skipping nodes — see the project review
priority #3 finding "Topology Ingestion Is Too Permissive".
"""

from __future__ import annotations

import threading
from dataclasses import dataclass, replace
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .vendors import (
    CONSOLE_LOGIN_OPTIONAL_VENDORS,
    CONSOLE_ONLY_VENDORS,
    DIAGRAM_ONLY_VENDORS,
    SIMULATED_VENDORS,
    VENDOR_TO_DEVICE_TYPE,
)

Transport = Literal["ssh", "console"]


@dataclass(frozen=True)
class Device:
    name: str
    vendor: str
    mgmt_ip: str
    mgmt_port: int
    credential_ref: str
    tags: tuple[str, ...] = ()
    # "ssh" = netmiko to mgmt_ip:mgmt_port. "console" = telnet to a GNS3 (or
    # terminal-server) console at console_host:console_port; see console.py.
    transport: Transport = "ssh"
    console_host: str = ""
    console_port: int = 0
    # A Simulated device: the Simulator answers its commands from sim_config
    # (its stored configuration, in its Vendor's own commands).
    simulated: bool = False
    sim_config: tuple[str, ...] = ()


Severity = Literal["error", "warning", "info"]


class TopologyWarning(BaseModel):
    """One issue found while ingesting a topology document.

    `error`   = the device was not indexed (agent will not be able to act on it).
    `warning` = the device was indexed but is unusable as-is.
    `info`    = informational (e.g. a diagram-only OS).
    """

    severity: Severity
    code: str
    message: str
    node_id: Optional[str] = None
    node_name: Optional[str] = None
    field: Optional[str] = None


# ---- input schema --------------------------------------------------------
# All fields are Optional so we can produce friendly warnings rather than
# Pydantic's 422 ValidationError. Unknown fields are allowed so cosmetic
# additions (position, icon, …) don't break ingest.


class _NetopsBlock(BaseModel):
    model_config = ConfigDict(extra="allow")

    vendor: Optional[str] = None
    mgmt_ip: Optional[str] = None
    mgmt_port: Optional[Any] = None  # validated manually so we can warn on bad ints
    credential_ref: Optional[str] = None
    tags: Optional[list[str]] = None
    transport: Optional[str] = None
    console_host: Optional[str] = None
    console_port: Optional[Any] = None
    simulated: Optional[bool] = None
    sim_config: Optional[list[str]] = None


class _TopologyNode(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    name: Optional[str] = None
    netops: Optional[_NetopsBlock] = None


class _TopologySection(BaseModel):
    model_config = ConfigDict(extra="allow")

    nodes: list[_TopologyNode] = Field(default_factory=list)


class _TopologyDocument(BaseModel):
    model_config = ConfigDict(extra="allow")

    topology: Optional[_TopologySection] = None


class TopologyStore:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._devices: dict[str, Device] = {}
        self._raw: dict[str, Any] = {}
        self._warnings: list[TopologyWarning] = []
        self._version: int = 0
        self._sim_world_cache: Optional[tuple[tuple[int, int, int], Any]] = None

    def load(self, document: dict[str, Any]) -> tuple[int, list[TopologyWarning]]:
        """Replace the cached topology.

        Returns ``(devices_indexed, warnings)``. Never raises on malformed
        input — a structurally invalid document just produces a single
        high-severity warning and indexes zero devices.
        """
        warnings: list[TopologyWarning] = []
        devices: dict[str, Device] = {}

        try:
            doc = _TopologyDocument.model_validate(document)
        except ValidationError as e:
            warnings.append(
                TopologyWarning(
                    severity="error",
                    code="invalid_document",
                    message=f"Topology document failed schema validation: {e.errors()[0]['msg']}",
                )
            )
            with self._lock:
                self._raw = document
                self._devices = {}
                self._warnings = warnings
                self._version += 1
                self._sim_world_cache = None
            return 0, warnings

        nodes = doc.topology.nodes if doc.topology else []
        for node in nodes:
            netops = node.netops
            name = (node.name or "").strip()
            node_id = node.id

            if netops is None:
                # Canvas-only node (e.g. a PC drawn for diagram clarity). Not an
                # error — just skip silently as before.
                continue

            if not name:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="missing_name",
                        message="Node has a netops block but no name; cannot be indexed.",
                        node_id=node_id,
                        field="name",
                    )
                )
                continue

            vendor = (netops.vendor or "").strip()
            if not vendor:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="missing_vendor",
                        message=f"{name}: missing vendor; cannot be indexed.",
                        node_id=node_id,
                        node_name=name,
                        field="vendor",
                    )
                )
                continue

            if vendor in DIAGRAM_ONLY_VENDORS:
                # Fine on the diagram; there is just nothing to connect to.
                warnings.append(
                    TopologyWarning(
                        severity="info",
                        code="diagram_only",
                        message=f"{name}: commands can't be run on {vendor} yet; it is shown on the diagram only.",
                        node_id=node_id,
                        node_name=name,
                        field="vendor",
                    )
                )
                continue

            if vendor not in VENDOR_TO_DEVICE_TYPE:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="unsupported_vendor",
                        message=(
                            f"{name}: vendor '{vendor}' is not supported. "
                            f"Supported: {', '.join(sorted(VENDOR_TO_DEVICE_TYPE))}."
                        ),
                        node_id=node_id,
                        node_name=name,
                        field="vendor",
                    )
                )
                continue

            simulated = bool(netops.simulated)
            if simulated and vendor not in SIMULATED_VENDORS:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="simulation_unsupported",
                        message=(
                            f"{name}: {vendor} can't be simulated yet "
                            f"(only {', '.join(sorted(SIMULATED_VENDORS))})."
                        ),
                        node_id=node_id,
                        node_name=name,
                        field="simulated",
                    )
                )
                continue
            # An OS with no SSH server is reached over its console unless told otherwise.
            default_transport = "console" if vendor in CONSOLE_ONLY_VENDORS else "ssh"
            transport_raw = (netops.transport or default_transport).strip().lower()
            if transport_raw not in ("ssh", "console"):
                warnings.append(
                    TopologyWarning(
                        severity="warning",
                        code="invalid_transport",
                        message=f"{name}: unknown transport {netops.transport!r}; using ssh.",
                        node_id=node_id,
                        node_name=name,
                        field="transport",
                    )
                )
                transport_raw = "ssh"
            transport: Transport = transport_raw  # type: ignore[assignment]
            if vendor in CONSOLE_ONLY_VENDORS and transport != "console" and not simulated:
                warnings.append(
                    TopologyWarning(
                        severity="warning",
                        code="console_only_vendor",
                        message=f"{name}: {vendor} has no SSH server; switch the connection to console.",
                        node_id=node_id,
                        node_name=name,
                        field="transport",
                    )
                )

            console_host = (netops.console_host or "").strip()
            console_port = 0
            if transport == "console" and not simulated:
                try:
                    console_port = int(netops.console_port or 0)
                    if not (0 < console_port <= 65535):
                        raise ValueError
                except (TypeError, ValueError):
                    console_port = 0
                if not console_host or not console_port:
                    warnings.append(
                        TopologyWarning(
                            severity="warning",
                            code="missing_console",
                            message=f"{name}: console connection needs a host and port; commands will fail to connect.",
                            node_id=node_id,
                            node_name=name,
                            field="console_port",
                        )
                    )

            credential_ref = (netops.credential_ref or "").strip()
            # Consoles may need no login at all (VPCS, an already logged-in
            # shell), so a credential is optional there; console.py reports
            # clearly if the device does ask for one.
            if not credential_ref and not simulated and transport == "console":
                if vendor not in CONSOLE_LOGIN_OPTIONAL_VENDORS:
                    # Still indexed so the agent sees it; the executor refuses
                    # to run with a clear message.
                    warnings.append(
                        TopologyWarning(
                            severity="warning",
                            code="missing_credential",
                            message=(
                                f"{name}: {vendor} consoles always ask for a login; "
                                "assign a credential."
                            ),
                            node_id=node_id,
                            node_name=name,
                            field="credential_ref",
                        )
                    )
                elif vendor not in CONSOLE_ONLY_VENDORS:
                    warnings.append(
                        TopologyWarning(
                            severity="info",
                            code="console_no_credential",
                            message=(
                                f"{name}: no credential set — fine if the console doesn't ask "
                                "for a login, otherwise assign one."
                            ),
                            node_id=node_id,
                            node_name=name,
                            field="credential_ref",
                        )
                    )
            elif not credential_ref and not simulated:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="missing_credential",
                        message=f"{name}: real devices require a credential reference.",
                        node_id=node_id,
                        node_name=name,
                        field="credential_ref",
                    )
                )
                continue

            mgmt_ip = (netops.mgmt_ip or "").strip()
            if not mgmt_ip and not simulated and transport == "ssh":
                # Indexed but unusable — the executor will fail when called, but
                # the user can still see the device in agent context.
                warnings.append(
                    TopologyWarning(
                        severity="warning",
                        code="missing_mgmt_ip",
                        message=f"{name}: missing management IP; commands will fail to connect.",
                        node_id=node_id,
                        node_name=name,
                        field="mgmt_ip",
                    )
                )

            mgmt_port: int = 22
            raw_port = netops.mgmt_port
            if raw_port is not None and raw_port != "":
                try:
                    mgmt_port = int(raw_port)
                    if mgmt_port <= 0 or mgmt_port > 65535:
                        raise ValueError("out of range")
                except (TypeError, ValueError):
                    warnings.append(
                        TopologyWarning(
                            severity="warning",
                            code="invalid_mgmt_port",
                            message=(
                                f"{name}: mgmt_port {raw_port!r} is not a valid TCP port; "
                                "falling back to 22."
                            ),
                            node_id=node_id,
                            node_name=name,
                            field="mgmt_port",
                        )
                    )
                    mgmt_port = 22

            if name in devices:
                warnings.append(
                    TopologyWarning(
                        severity="error",
                        code="duplicate_name",
                        message=(
                            f"Duplicate device name '{name}'. Device names must be unique; "
                            "the first occurrence was kept."
                        ),
                        node_id=node_id,
                        node_name=name,
                        field="name",
                    )
                )
                continue

            tags_raw = netops.tags or ()
            tags = tuple(str(t) for t in tags_raw)

            devices[name] = Device(
                name=name,
                vendor=vendor,
                mgmt_ip=mgmt_ip,
                mgmt_port=mgmt_port,
                credential_ref=credential_ref,
                tags=tags,
                transport=transport,
                console_host=console_host,
                console_port=console_port,
                simulated=simulated,
                sim_config=tuple(str(c) for c in netops.sim_config or ()),
            )

        warnings.extend(_port_warnings(devices, document))
        with self._lock:
            self._raw = document
            self._devices = devices
            self._warnings = warnings
            self._version += 1
            self._sim_world_cache = None
        return len(devices), warnings

    def set_sim_config(self, name: str, config: list[str]) -> None:
        """Store a Simulated device's new configuration after a commit, in
        the cached document too, until the app pushes the saved Topology."""
        with self._lock:
            device = self._devices[name]
            self._devices[name] = replace(device, sim_config=tuple(config))
            topo = self._raw.get("topology") if isinstance(self._raw, dict) else None
            for node in (topo or {}).get("nodes") or []:
                if isinstance(node, dict) and (node.get("name") or "").strip() == name:
                    if isinstance(node.get("netops"), dict):
                        node["netops"]["sim_config"] = list(config)
            self._version += 1
            self._sim_world_cache = None

    def sim_world(self) -> Any:
        """Return a cached Simulator World for the current topology snapshot.

        Keyed on `(id(_raw), id(_devices), _version)` so both store updates and
        direct test monkeypatches of `_raw`/`_devices` invalidate automatically.
        """
        from . import sim

        with self._lock:
            key = (id(self._raw), id(self._devices), self._version)
            cached = self._sim_world_cache
            if cached is not None and cached[0] == key:
                return cached[1]
            world = sim.world_from_topology(list(self._devices.values()), self._raw)
            self._sim_world_cache = (key, world)
            return world

    def get(self, name: str) -> Device:
        with self._lock:
            if name in self._devices:
                return self._devices[name]
            # Case-insensitive fallback so LLM casing slips resolve the same
            # way here as in the diagram tools (findNodeByName in lib/nodeNames.ts).
            # Unambiguous matches only: the loader's duplicate check is
            # exact-case, so e.g. "R1" and "r1" can legitimately coexist.
            matches = [
                d for n, d in self._devices.items() if n.lower() == name.lower()
            ]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                raise KeyError(f"ambiguous device name: {name}")
            raise KeyError(f"unknown device: {name}")

    def list(self) -> list[Device]:
        with self._lock:
            return list(self._devices.values())

    def raw(self) -> dict[str, Any]:
        with self._lock:
            return self._raw

    def warnings(self) -> list[TopologyWarning]:
        with self._lock:
            return list(self._warnings)


def _port_warnings(devices: dict[str, Device], document: dict[str, Any]) -> list[TopologyWarning]:
    """Links naming a port a Simulated device doesn't have (a simulated
    Cisco router is a 7200 with six ports): the Simulator leaves them out."""
    from . import sim

    return [
        TopologyWarning(
            severity="warning",
            code="unknown_port",
            message=f"{name}: no port {port} on this simulated device; its Link is ignored.",
            node_name=name,
            field="links",
        )
        for name, port in sim.unknown_ports(list(devices.values()), document)
    ]
