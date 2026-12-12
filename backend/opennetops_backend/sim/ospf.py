"""OSPF in the Simulator, part one: which interfaces run OSPF, who becomes
neighbours with whom and in which state, and the DR/BDR election.

Everything is computed at once from both ends' settings, as the end state
FRR settles in (no timers): a healthy adjacency is Full; a mismatch leaves
the state real FRR gets stuck in. Routes are in ospf_routes.py.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Interface
from typing import TYPE_CHECKING, Optional

from .model import OspfConfig, OspfIface

if TYPE_CHECKING:
    from .network import Network

# Calibrated against FRR in VyOS 2026.02 (see the captures): interfaces
# report 10 Gbit/s, so the 100 Mbit/s reference bandwidth gives cost 1.
DEFAULT_COST = 1
LOOPBACK_COST = 0
BANDWIDTH_MBIT = 10000


@dataclass
class OspfNeighbor:
    device: str
    router_id: IPv4Address
    priority: int
    state: str  # "Full", "2-Way", "ExStart", "Exchange"
    role: str  # the neighbour's role: "DR", "Backup", "DROther", or "-" (point-to-point)
    address: IPv4Address  # the neighbour's address on the link
    iface: str  # our interface
    local: IPv4Address  # our address on the link
    dead: int
    usable: bool = True  # whether shortest paths may cross this adjacency


@dataclass
class OspfIfaceState:
    name: str
    cfg: OspfIface
    address: IPv4Interface
    cost: int
    network_type: str  # "BROADCAST", "POINTOPOINT", "LOOPBACK"
    state: str  # "DR", "Backup", "DROther", "Point-To-Point", "Loopback"
    mtu: int
    dr: Optional[tuple[IPv4Address, IPv4Address]] = None  # (router ID, address)
    bdr: Optional[tuple[IPv4Address, IPv4Address]] = None
    neighbors: list[OspfNeighbor] = field(default_factory=list)


@dataclass
class OspfRouter:
    device: str
    cfg: OspfConfig
    router_id: IPv4Address
    interfaces: dict[str, OspfIfaceState] = field(default_factory=dict)
    _areas_key: tuple[int, int] = field(default=(-1, -1), init=False, repr=False, compare=False)
    _areas_cache: list[str] = field(default_factory=list, init=False, repr=False, compare=False)
    _area_set_cache: frozenset[str] = field(default_factory=frozenset, init=False, repr=False, compare=False)
    _is_abr_cache: bool = field(default=False, init=False, repr=False, compare=False)

    def _sync_areas(self) -> None:
        key = (id(self.interfaces), len(self.interfaces))
        if self._areas_key != key:
            area_set = frozenset(i.cfg.area for i in self.interfaces.values())
            self._area_set_cache = area_set
            self._areas_cache = sorted(area_set, key=lambda a: int(IPv4Address(a)))
            self._is_abr_cache = len(area_set) > 1 and "0.0.0.0" in area_set
            self._areas_key = key

    @property
    def areas(self) -> list[str]:
        self._sync_areas()
        return self._areas_cache

    @property
    def area_set(self) -> frozenset[str]:
        self._sync_areas()
        return self._area_set_cache

    @property
    def neighbors(self) -> list[OspfNeighbor]:
        return [n for i in self.interfaces.values() for n in i.neighbors]

    @property
    def is_abr(self) -> bool:
        """Cisco-style ABR: in more than one area, with the backbone among them."""
        self._sync_areas()
        return self._is_abr_cache

    @property
    def is_asbr(self) -> bool:
        return bool(self.cfg.redistribute or self.cfg.default_originate)


def router_id(net: "Network", device: str, cfg: OspfConfig) -> IPv4Address:
    """The configured router ID, else the highest loopback address, else the
    highest interface address (what FRR's zebra picks)."""
    if cfg.router_id:
        return cfg.router_id
    ifaces = net.states[device].interfaces.values()
    loop = [a.ip for i in ifaces if i.loopback for a in i.addresses if not a.ip.is_loopback]
    other = [a.ip for i in ifaces if not i.loopback for a in i.addresses]
    return max(loop or other or [IPv4Address("0.0.0.0")])


def build_routers(net: "Network") -> dict[str, OspfRouter]:
    """Every OSPF router, with its interfaces, neighbours and elections."""
    routers: dict[str, OspfRouter] = {}
    for device, st in net.states.items():
        if not st.ospf:
            continue
        r = OspfRouter(device, st.ospf, router_id(net, device, st.ospf))
        for name, oc in st.ospf.interfaces.items():
            iface = st.interfaces.get(name)
            if iface is None or not iface.addresses or not net.oper_up(device, iface):
                continue
            addr = next((a for a in iface.addresses if not a.ip.is_loopback), None)
            if addr is None:
                continue
            # A loopback is a host route, unless it advertises its subnet
            # (IOS, with network type point-to-point).
            loop = iface.loopback and not oc.loopback_subnet
            ntype = "LOOPBACK" if loop else "POINTOPOINT" if oc.network == "point-to-point" else "BROADCAST"
            cost = oc.cost or (LOOPBACK_COST if iface.loopback else DEFAULT_COST)
            state = {"LOOPBACK": "Loopback", "POINTOPOINT": "Point-To-Point"}.get(ntype, "DROther")
            r.interfaces[name] = OspfIfaceState(name, oc, addr, cost, ntype, state, iface.mtu)
        routers[device] = r
    _adjacencies(net, routers)
    return routers


def _compatible(a: OspfIfaceState, b: OspfIfaceState, ra: OspfRouter, rb: OspfRouter) -> bool:
    """Whether two interfaces' hellos are accepted: same subnet, area, timers
    and area type, and distinct router IDs."""
    if a.address.network != b.address.network or a.cfg.area != b.cfg.area:
        return False
    if (a.cfg.hello, a.cfg.dead) != (b.cfg.hello, b.cfg.dead):
        return False
    if ra.cfg.areas[a.cfg.area].kind != rb.cfg.areas[b.cfg.area].kind:
        return False
    return ra.router_id != rb.router_id


def _mtu_state(a: OspfIfaceState, b: OspfIfaceState, exstart_both: bool = False) -> Optional[str]:
    """Where an MTU mismatch leaves `a`'s view of `b`, or None if it doesn't
    matter. A router refuses database descriptions from a neighbour with a
    larger MTU than its own (unless told to ignore MTUs): it stays in
    ExStart, while the neighbour that accepted its packets waits in
    Exchange."""
    refuses_b = b.mtu > a.mtu and not a.cfg.mtu_ignore
    refused_by_b = a.mtu > b.mtu and not b.cfg.mtu_ignore
    if refused_by_b and exstart_both:
        return "ExStart"  # IOS: neither end gets past ExStart
    return "ExStart" if refuses_b else "Exchange" if refused_by_b else None


def _adjacencies(net: "Network", routers: dict[str, OspfRouter]) -> None:
    # Group the active, non-passive OSPF interfaces by segment.
    segments: dict[int, list[tuple[OspfRouter, OspfIfaceState]]] = {}
    for r in routers.values():
        for i in r.interfaces.values():
            if i.network_type == "LOOPBACK" or i.cfg.passive:
                if i.network_type == "BROADCAST":
                    i.state = "DR"  # alone on its network
                    i.dr = (r.router_id, i.address.ip)
                continue
            seg = net.segment_of(r.device, i.name)
            if seg is not None:
                segments.setdefault(seg, []).append((r, i))

    for members in segments.values():
        broadcast = [(r, i) for r, i in members if i.network_type == "BROADCAST"]
        for r, i in broadcast:
            # DR/BDR election among the routers whose hellos this one
            # accepts (alone, it elects itself): highest priority, then
            # highest router ID.
            heard = [(rb, ib) for rb, ib in broadcast if ib is i or _compatible(i, ib, r, rb)]
            candidates = sorted(
                ((ib.cfg.priority, int(rb.router_id), rb, ib) for rb, ib in heard if ib.cfg.priority > 0),
                key=lambda t: (t[0], t[1]),
                reverse=True,
            )
            dr = candidates[0] if candidates else None
            bdr = candidates[1] if len(candidates) > 1 else None
            if dr:
                i.dr = (dr[2].router_id, dr[3].address.ip)
            if bdr:
                i.bdr = (bdr[2].router_id, bdr[3].address.ip)
            i.state = "DR" if dr and dr[3] is i else "Backup" if bdr and bdr[3] is i else "DROther"

        for r, i in members:
            for rb, ib in members:
                if ib is i or not _compatible(i, ib, r, rb):
                    continue
                p2p = i.network_type == ib.network_type == "POINTOPOINT"
                mixed = i.network_type != ib.network_type
                if p2p or mixed:
                    # With mismatched types, the broadcast side makes itself
                    # DR and takes the other router for its backup.
                    state, role = "Full", "-" if i.network_type == "POINTOPOINT" else "Backup"
                else:
                    adjacent = ib.state in ("DR", "Backup") or i.state in ("DR", "Backup")
                    state, role = ("Full" if adjacent else "2-Way"), ib.state
                stuck = _mtu_state(i, ib, r.cfg.mtu_exstart)
                if state == "Full" and stuck:
                    state = stuck
                i.neighbors.append(
                    OspfNeighbor(
                        rb.device, rb.router_id, ib.cfg.priority, state, role,
                        ib.address.ip, i.name, i.address.ip, ib.cfg.dead,
                        # Mismatched network types form an adjacency whose
                        # link descriptions don't agree: no paths across it.
                        usable=state in ("Full", "2-Way") and not mixed,
                    )
                )
