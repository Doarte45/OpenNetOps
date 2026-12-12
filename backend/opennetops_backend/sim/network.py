"""The simulated network: Devices joined by Links into segments, each
Device's routing table, and hop-by-hop traces through them.

There is no traffic. A trace follows the routing tables: at each Device it
looks up the destination, finds the next hop's owner on the egress
interface's segment (what ARP would find), and moves there.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from ipaddress import IPv4Address, IPv4Network
from typing import Literal, Optional

from . import ospf_routes
from .model import DeviceState, Iface, NextHop, Route, StaticRoute
from .ospf import OspfRouter, build_routers

Port = tuple[str, str]  # (device name, interface name)

MAX_HOPS = 30

# How FRR lists routes for the same prefix: OSPF's own copy of a connected
# network first, then local, connected, kernel, static.
KIND_ORDER = {"O": -1, "L": 0, "C": 1, "K": 2, "S": 4}


def _rank(r: Route) -> tuple[int, int]:
    """Selection preference: lower distance wins; between a connected and a
    local route for the same /32 (a loopback address), connected wins."""
    return (r.distance, 1 if r.kind == "L" else 0)


@dataclass
class OspfView:
    routers: dict[str, OspfRouter]
    routes: dict[str, list["ospf_routes.OspfRoute"]]
    spf: dict[tuple[str, str], tuple[dict[str, int], dict[str, set[tuple[str, Optional[IPv4Address]]]]]] = field(
        default_factory=dict
    )


@dataclass
class Network:
    """`states` holds the Simulated devices; `links` may also name Nodes that
    aren't simulated (real Devices, or drawings), which traffic can reach but
    the Simulator can't follow."""

    states: dict[str, DeviceState]
    links: list[tuple[Port, Port]]
    # Unmanaged switches and hubs: every port of one is the same segment.
    bridges: frozenset[str] = frozenset()
    _segment: dict[Port, int] = field(default_factory=dict, init=False)
    _members: dict[int, list[Port]] = field(default_factory=dict, init=False)
    _rib: dict[str, list[Route]] = field(default_factory=dict, init=False)
    _selected_rib: dict[str, list[Route]] = field(default_factory=dict, init=False)
    _local_addrs: dict[str, frozenset[IPv4Address]] = field(default_factory=dict, init=False)
    _peers_cache: dict[Port, list[Port]] = field(default_factory=dict, init=False)
    _trace_cache: dict[tuple[str, IPv4Address], "Trace"] = field(default_factory=dict, init=False)
    _ospf: Optional["OspfView"] = field(default=None, init=False)

    def __post_init__(self) -> None:
        # Segments (union-find): a Link joins its two ports, and a bridge
        # joins all of its ports.
        parent: dict[Port, Port] = {}

        def find(p: Port) -> Port:
            parent.setdefault(p, p)
            while parent[p] != p:
                parent[p] = parent[parent[p]]
                p = parent[p]
            return p

        for a, b in self.links:
            parent[find(a)] = find(b)
        by_bridge: dict[str, Port] = {}
        for p in list(parent):
            if p[0] in self.bridges:
                first = by_bridge.setdefault(p[0], p)
                parent[find(p)] = find(first)
        roots: dict[Port, int] = {}
        for p in list(parent):
            seg = roots.setdefault(find(p), len(roots))
            self._segment[p] = seg
            self._members.setdefault(seg, []).append(p)

    # ---- interfaces -----------------------------------------------------

    def segment_of(self, device: str, iface: str) -> Optional[int]:
        return self._segment.get((device, iface))

    def ospf(self) -> "OspfView":
        """Every OSPF router's neighbours and routes, computed once."""
        if self._ospf is None:
            routers = build_routers(self)
            routes, spf = ospf_routes.compute_with_spf(self, routers)
            self._ospf = OspfView(routers, routes, spf)
        return self._ospf

    def linked(self, device: str, iface: str) -> bool:
        return (device, iface) in self._segment

    def oper_up(self, device: str, iface: Iface) -> bool:
        if not iface.admin_up:
            return False
        if iface.loopback or self.linked(device, iface.name):
            return True
        state = self.states.get(device)
        return state is not None and state.carrier_unlinked

    def peers(self, device: str, iface: str) -> list[Port]:
        """The other ports on this interface's segment."""
        key = (device, iface)
        cached = self._peers_cache.get(key)
        if cached is not None:
            return cached
        seg = self._segment.get(key)
        if seg is None:
            out: list[Port] = []
        else:
            out = [p for p in self._members[seg] if p != key and p[0] not in self.bridges]
        self._peers_cache[key] = out
        return out

    def local_addresses(self, device: str) -> frozenset[IPv4Address]:
        cached = self._local_addrs.get(device)
        if cached is not None:
            return cached
        state = self.states[device]
        addrs = frozenset(
            a.ip
            for i in state.interfaces.values()
            if self.oper_up(device, i)
            for a in i.addresses
        )
        self._local_addrs[device] = addrs
        return addrs

    # ---- routing --------------------------------------------------------

    def routes(self, device: str) -> list[Route]:
        if device not in self._rib:
            self._rib[device] = self._build_rib(device)
        return self._rib[device]

    def _build_rib(self, device: str) -> list[Route]:
        """The routing table, as FRR builds it: a connected and a local (/32)
        route per address on an interface that is up, an inactive kernel
        route per address on one without carrier, and static routes whose
        next hops resolve — directly on a connected network, or recursively
        through another route. A static route with no resolvable next hop
        isn't installed at all."""
        state = self.states[device]
        routes: list[Route] = []
        for i in state.interfaces.values():
            if not i.admin_up:
                continue
            up = self.oper_up(device, i)
            for a in i.addresses:
                if a.ip.is_loopback:
                    continue
                nh = (NextHop(None, i.name),)
                if up:
                    routes.append(Route(a.network, "C", 0, nh))
                    routes.append(Route(IPv4Network(f"{a.ip}/32"), "L", 0, nh))
                else:
                    routes.append(Route(a.network, "K", 0, nh, active=False))
        for o in self.ospf().routes.get(device, []):
            # FRR lists equal-cost next hops by address.
            ordered = sorted(o.hops, key=lambda h: (int(h[1]) if h[1] else -1, h[0]))
            hops = tuple(NextHop(gw, iface) for iface, gw in ordered)
            routes.append(
                Route(o.prefix, "O", 110, hops, blackhole=o.discard, metric=o.cost, ospf_path=o.path)
            )
        by_prefix: dict[tuple[IPv4Network, int], list[StaticRoute]] = {}
        for sr in state.static_routes:
            by_prefix.setdefault((sr.prefix, sr.distance), []).append(sr)
        pending = dict(by_prefix)
        # Resolve in passes, so a next hop may resolve through a static
        # route that itself resolved in an earlier pass.
        for _ in range(4):
            progressed = False
            for key, srs in list(pending.items()):
                route = self._resolve_static(device, key[0], srs, routes)
                if route is not None:
                    routes.append(replace(route, distance=key[1]))
                    del pending[key]
                    progressed = True
            if not progressed:
                break
        best: dict[IPv4Network, tuple[int, int]] = {}
        for r in routes:
            if r.active:
                best[r.prefix] = min(best.get(r.prefix, _rank(r)), _rank(r))
        return sorted(
            (replace(r, selected=r.active and best.get(r.prefix) == _rank(r)) for r in routes),
            key=lambda r: (int(r.prefix.network_address), r.prefix.prefixlen, KIND_ORDER[r.kind]),
        )

    def _resolve_static(
        self, device: str, prefix: IPv4Network, srs: list[StaticRoute], routes: list[Route]
    ) -> Optional[Route]:
        state = self.states[device]
        if any(sr.blackhole for sr in srs):
            return Route(prefix, "S", 1, blackhole=True)
        hops: list[NextHop] = []
        seen: set[tuple] = set()
        for sr in srs:
            hop: Optional[NextHop] = None
            if sr.iface:
                i = state.interfaces.get(sr.iface)
                if i is not None and self.oper_up(device, i):
                    hop = NextHop(sr.next_hop, sr.iface)
            elif sr.next_hop is not None:
                via = self._lpm(
                    [
                        r for r in routes
                        if r.active and r.kind != "L" and r.prefix != prefix
                        and (state.resolve_via_default or r.prefix.prefixlen > 0)
                    ],
                    sr.next_hop,
                )
                if via is not None and via.kind == "C":
                    hop = NextHop(sr.next_hop, via.nexthops[0].iface)
                elif via is not None and via.nexthops and not via.blackhole:
                    first = via.nexthops[0]
                    hop = NextHop(
                        sr.next_hop, first.iface, recursive=True,
                        via=first.forward_to or sr.next_hop,
                    )
            if hop is None:
                continue
            key = (hop.forward_to, hop.iface)
            hops.append(replace(hop, dup=key in seen))
            seen.add(key)
        return Route(prefix, "S", 1, tuple(hops)) if hops else None

    @staticmethod
    def _lpm(routes: list[Route], dst: IPv4Address) -> Optional[Route]:
        hits = [r for r in routes if dst in r.prefix]
        return max(hits, key=lambda r: (r.prefix.prefixlen, -r.distance), default=None)

    def lookup(self, device: str, dst: IPv4Address) -> Optional[Route]:
        """Longest-prefix match over the selected routes."""
        sel = self._selected_rib.get(device)
        if sel is None:
            sel = sorted(
                (r for r in self.routes(device) if r.selected),
                key=lambda r: (-r.prefix.prefixlen, r.distance),
            )
            self._selected_rib[device] = sel
        for r in sel:
            if dst in r.prefix:
                return r
        return None

    @staticmethod
    def forwarding(route: Route) -> tuple[Optional[IPv4Address], Optional[str]]:
        """(next-hop address or None for on-link, egress interface)."""
        hop = next((h for h in route.nexthops if not h.dup), None)
        return (hop.forward_to, hop.iface) if hop else (None, None)

    def source_address(self, device: str, dst: IPv4Address) -> Optional[IPv4Address]:
        """The address `device` sends from towards `dst`: its own address
        when `dst` is local, else the first address of the egress interface."""
        if dst in self.local_addresses(device):
            return dst
        route = self.lookup(device, dst)
        gateway, iface = self.forwarding(route) if route else (None, None)
        if route is None or iface is None:
            return None
        i = self.states[device].interfaces[iface]
        # Linux prefers the address on the same network as the next hop.
        target = gateway or dst
        on_net = [a.ip for a in i.addresses if target in a.network]
        return (on_net or [a.ip for a in i.addresses] or [None])[0]

    # ---- traces ---------------------------------------------------------

    def trace(self, src: str, dst: IPv4Address) -> "Trace":
        """Follow `dst` from `src` through the routing tables."""
        key = (src, dst)
        cached = self._trace_cache.get(key)
        if cached is not None:
            return cached
        res = self._trace_uncached(src, dst)
        self._trace_cache[key] = res
        return res

    def _trace_uncached(self, src: str, dst: IPv4Address) -> "Trace":
        hops: list[Hop] = []
        cur = src
        for _ in range(MAX_HOPS):
            if dst in self.local_addresses(cur):
                return Trace(hops, "reached", cur)
            if cur != src and not self.states[cur].forwarding:
                return Trace(hops, "dropped", cur)
            route = self.lookup(cur, dst)
            if route is None:
                return Trace(hops, "no_route", cur)
            if route.blackhole:
                return Trace(hops, "blackhole", cur)
            gateway, iface = self.forwarding(route)
            assert iface is not None
            target = gateway or dst
            owner, outside = self._owner_on_segment(cur, iface, target)
            if owner is None:
                if outside:
                    return Trace(hops, "left_simulation", cur, outside=outside)
                return Trace(hops, "host_unreachable", cur)
            peer, peer_iface = owner
            hops.append(Hop(peer, self._reply_address(peer, peer_iface, target), peer_iface, cur, iface))
            cur = peer
        return Trace(hops, "ttl_exceeded", cur)

    def _owner_on_segment(
        self, device: str, iface: str, target: IPv4Address
    ) -> tuple[Optional[Port], Optional[str]]:
        """Who answers ARP for `target` on this interface's segment, and
        failing that, the first Node there the Simulator can't see into."""
        outside: Optional[str] = None
        for peer, peer_iface in self.peers(device, iface):
            state = self.states.get(peer)
            if state is None:
                outside = outside or peer
                continue
            i = state.interfaces.get(peer_iface)
            if i is None or not self.oper_up(peer, i):
                continue
            if any(a.ip == target for a in i.addresses):
                return (peer, peer_iface), None
        return None, outside

    def _reply_address(self, device: str, iface: str, target: IPv4Address) -> IPv4Address:
        i = self.states[device].interfaces[iface]
        if any(a.ip == target for a in i.addresses):
            return target
        return i.addresses[0].ip if i.addresses else target


Outcome = Literal[
    "reached", "no_route", "blackhole", "host_unreachable", "left_simulation", "ttl_exceeded",
    "dropped",
]


@dataclass(frozen=True)
class Hop:
    device: str
    address: IPv4Address  # the address the Device would answer from
    iface: str = ""  # where it arrived
    prev: str = ""  # the Device it came from
    prev_iface: str = ""  # and the interface it left by


@dataclass(frozen=True)
class Trace:
    hops: list[Hop]
    outcome: Outcome
    at: str  # the Device where the trace ended
    outside: Optional[str] = None  # for left_simulation: the Node it went to
