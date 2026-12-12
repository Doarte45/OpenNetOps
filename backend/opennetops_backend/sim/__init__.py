"""The Simulator: answers Simulated devices' commands from their stored
configuration and the Topology's Links, without sending any traffic.

See docs/adr/0001-network-simulator.md. The network model (`network.py`) is
vendor-neutral; each Vendor with a simulator has a front end that parses its
configuration into that model and speaks its command line (`vyos.py`).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from types import ModuleType
from typing import Any, Literal, Optional

from . import ios, vpcs, vyos, vyos_terminal
from .network import Network, Port
from .paths import path as probe_path

# Vendor → front end. Only these Vendors may be marked simulated.
FRONT_ENDS: dict[str, ModuleType] = {"vyos": vyos, "vpcs": vpcs, "cisco_ios": ios}
# Vendor → its command line for a Terminal session (see run_line).
TERMINALS = {"vyos": vyos_terminal.run_line, "vpcs": vpcs.run_line, "cisco_ios": ios.run_line}
# Vendor → what its `?` key answers as you type, for Vendors where `?` asks
# for help instead of being typed (see complete).
HELP_KEYS = {"vyos": vyos_terminal.complete, "cisco_ios": ios.complete}

# Nodes with no Device config that the Simulator treats as an unmanaged
# switch: GNS3's built-in Ethernet switch and hub import this way. Mirrors
# the Kinds marked `bridges` in app/src/lib/kinds.ts (kinds.test.ts checks).
BRIDGE_KINDS = {"switch", "hub"}
BRIDGE_NODE_TYPES = {"ethernet_switch", "ethernet_hub"}
SIMULATED_VENDORS = frozenset(FRONT_ENDS)


@dataclass(frozen=True)
class SimNode:
    name: str
    vendor: str
    config: tuple[str, ...]


class World:
    """One consistent view of the simulated network: every Simulated
    device's configuration plus the Links. Immutable; `with_tree` returns a
    new World with one Device's configuration replaced."""

    def __init__(
        self,
        nodes: dict[str, SimNode],
        links: list[tuple[Port, Port]],
        bridges: frozenset[str] = frozenset(),
    ) -> None:
        self._nodes = nodes
        self._links = links
        self._bridges = bridges
        self._trees = {n.name: FRONT_ENDS[n.vendor].load(list(n.config)) for n in nodes.values()}
        linked: dict[str, list[str]] = {}
        for a, b in links:
            linked.setdefault(a[0], []).append(a[1])
            linked.setdefault(b[0], []).append(b[1])
        self._linked = linked
        self._net: Optional[Network] = None

    def vendor(self, device: str) -> str:
        return self._nodes[device].vendor

    def front_end(self, device: str) -> ModuleType:
        return FRONT_ENDS[self.vendor(device)]

    def tree(self, device: str) -> Any:
        return self._trees[device]

    def devices(self, vendor: str) -> list[str]:
        """The Simulated devices of one Vendor, in Topology order."""
        return [n.name for n in self._nodes.values() if n.vendor == vendor]

    def linked(self, device: str) -> list[str]:
        return self._linked.get(device, [])

    def with_tree(self, device: str, tree: Any) -> "World":
        w = World.__new__(World)
        w._nodes, w._links, w._bridges, w._linked, w._net = (
            self._nodes, self._links, self._bridges, self._linked, None
        )
        w._trees = {**self._trees, device: tree}
        return w

    def network(self) -> Network:
        if self._net is None:
            states = {
                name: self.front_end(name).state(name, tree, self.linked(name))
                for name, tree in self._trees.items()
            }
            self._net = Network(states, self._links, self._bridges)
        return self._net


def world_from_topology(devices: list[Any], raw: dict[str, Any]) -> World:
    """Build the World from the indexed Devices and the raw `.onops`
    document (for its Links, and the names of Nodes that aren't simulated)."""
    nodes = {
        d.name: SimNode(d.name, d.vendor, tuple(d.sim_config))
        for d in devices
        if d.simulated and d.vendor in FRONT_ENDS
    }
    vendors = {n.name: n.vendor for n in nodes.values()}
    links, bridges = _topology_links(raw, vendors)
    return World(nodes, links, frozenset(bridges))


def _topology_links(raw: dict[str, Any], vendors: dict[str, str]) -> tuple[list[tuple[Port, Port]], set[str]]:
    """The Links between named Nodes, with ports as each front end names
    them, and the Nodes the Simulator treats as an unmanaged switch."""
    topo = raw.get("topology") if isinstance(raw, dict) else None
    topo = topo if isinstance(topo, dict) else {}
    names: dict[str, str] = {}
    bridges: set[str] = set()
    for n in topo.get("nodes") or []:
        if isinstance(n, dict):
            nid = n.get("node_id") or n.get("id")
            if isinstance(nid, str) and isinstance(n.get("name"), str):
                names[nid] = n["name"].strip()
                unmanaged = not n.get("netops")
                if unmanaged and (n.get("kind") in BRIDGE_KINDS or n.get("node_type") in BRIDGE_NODE_TYPES):
                    bridges.add(names[nid])
    links: list[tuple[Port, Port]] = []
    for link in topo.get("links") or []:
        if not isinstance(link, dict):
            continue
        a, b = names.get(link.get("source")), names.get(link.get("target"))
        ia, ib = link.get("source_interface"), link.get("target_interface")
        if a and b and isinstance(ia, str) and isinstance(ib, str) and ia and ib:
            links.append(((a, _port(vendors, a, ia)), (b, _port(vendors, b, ib))))
    return links, bridges


def unknown_ports(devices: list[Any], raw: dict[str, Any]) -> list[Port]:
    """Linked ports a Simulated device doesn't have: a front end with fixed
    ports (IOS's 7200) lists them as `PORTS`."""
    vendors = {d.name: d.vendor for d in devices if d.simulated and d.vendor in FRONT_ENDS}
    links, _ = _topology_links(raw, vendors)
    unknown: list[Port] = []
    for port in (p for link in links for p in link):
        fixed = getattr(FRONT_ENDS.get(vendors.get(port[0], "")), "PORTS", None)
        if fixed is not None and port[1] not in fixed and port not in unknown:
            unknown.append(port)
    return unknown


def _port(vendors: dict[str, str], device: str, iface: str) -> str:
    """A Link's port as the Device's front end names it (IOS takes `Fa0/0`
    for `FastEthernet0/0`)."""
    fe = FRONT_ENDS.get(vendors.get(device, ""))
    rename = getattr(fe, "link_iface", None)
    return rename(iface) if rename else iface


@dataclass
class SimResult:
    ok: bool
    outputs: list[tuple[str, str]]  # (command, output)
    error: Optional[str] = None
    # The Device's new stored configuration, when a commit changed it.
    config: Optional[list[str]] = None
    # Per output: the path a ping/traceroute took (see paths.py), else None.
    paths: list[Optional[dict[str, Any]]] = field(default_factory=list)


def run_batch(
    world: World, device: str, mode: Literal["show", "config"], commands: list[str]
) -> SimResult:
    fe = world.front_end(device)
    if mode == "show":
        paths = []
        for c in commands:
            target = fe.probe(world, device, c)
            paths.append(probe_path(world.network(), device, c, *target) if target else None)
        return SimResult(True, [(c, fe.run_show(world, device, c)) for c in commands], paths=paths)
    transcript, error, committed = fe.run_config(world, device, commands)
    config = fe.dump(committed) if committed is not None else None
    return SimResult(error is None, [("; ".join(commands), transcript)], error, config)


@dataclass
class LineResult:
    output: str
    # Printed after the output; where the user types the next line.
    prompt: str
    # The session's state, to send back with the next line.
    state: dict[str, Any]
    # The Device's new stored configuration, when this line committed one.
    config: Optional[list[str]] = None
    # The line ended the session (`exit` at the top level).
    closed: bool = False


def run_line(world: World, device: str, state: dict[str, Any], line: str) -> LineResult:
    """Answer one line typed in a Terminal session on a Simulated device. An
    empty line on an empty state opens the session: no output, the prompt."""
    vendor = world.vendor(device)
    out, prompt, nxt, committed, closed = TERMINALS[vendor](world, device, state, line)
    config = world.front_end(device).dump(committed) if committed is not None else None
    return LineResult(out, prompt, nxt, config, closed)


def complete(world: World, device: str, state: dict[str, Any], line: str) -> str:
    """What the help key (`?`) shows after `line`, the unfinished line of a
    Terminal session in `state`; empty for a Vendor without one."""
    fn = HELP_KEYS.get(world.vendor(device))
    return fn(world, device, state, line) if fn else ""
