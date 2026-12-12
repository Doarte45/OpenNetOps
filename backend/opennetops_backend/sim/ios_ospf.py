"""OSPF on a simulated IOS router: what `router ospf` and the interfaces'
`ip ospf` lines keep, and how that becomes the Simulator's vendor-neutral
OspfConfig (model.py), which ospf.py and ospf_routes.py run.

IOS specifics kept here: an interface joins an area by `ip ospf PID area`
or by the most specific `network ADDRESS WILDCARD area` matching its
primary address; costs come from the reference bandwidth (100 Mb/s unless
`auto-cost`); an area is shown the way it was first typed (`1` or
`0.0.0.1`). The Simulator models one OSPF process.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Network
from typing import TYPE_CHECKING, Optional

from .model import OspfArea, OspfConfig, OspfIface, OspfRange

if TYPE_CHECKING:
    from .ios_config import IosConfig, IosIface

# Interface bandwidth in kbit/s, as IOS reports it on the 7200.
BANDWIDTH = {"FastEthernet": 100000, "GigabitEthernet": 1000000, "Loopback": 8000000}


@dataclass
class IfOspf:
    """An interface's `ip ospf` settings."""

    area: Optional[str] = None  # dotted; set by `ip ospf PID area`
    pid: Optional[int] = None
    cost: Optional[int] = None
    priority: Optional[int] = None
    hello: Optional[int] = None
    dead: Optional[int] = None
    network: Optional[str] = None  # "point-to-point" or "broadcast"
    mtu_ignore: bool = False


@dataclass
class AreaCfg:
    kind: str = "normal"  # "normal", "stub", "nssa"
    no_summary: bool = False
    # prefix → (advertise, cost)
    ranges: dict[IPv4Network, tuple[bool, Optional[int]]] = field(default_factory=dict)

    @property
    def empty(self) -> bool:
        return self.kind == "normal" and not self.ranges


@dataclass(frozen=True)
class Network:
    address: IPv4Address
    wildcard: IPv4Address
    area: str  # dotted

    def matches(self, addr: IPv4Address) -> bool:
        care = ~int(self.wildcard) & 0xFFFFFFFF
        return int(addr) & care == int(self.address) & care

    @property
    def specificity(self) -> int:
        return bin(~int(self.wildcard) & 0xFFFFFFFF).count("1")


@dataclass
class IosOspf:
    pid: int
    router_id: Optional[IPv4Address] = None
    reference: int = 100  # Mbit/s
    areas: dict[str, AreaCfg] = field(default_factory=dict)
    networks: list[Network] = field(default_factory=list)
    passive_default: bool = False
    passive: set[str] = field(default_factory=set)
    # Under `passive-interface default`: the interfaces taken back out.
    active: set[str] = field(default_factory=set)
    # "static"/"connected" → with `subnets`
    redistribute: dict[str, bool] = field(default_factory=dict)
    # (always, metric, metric type)
    default_originate: Optional[tuple[bool, Optional[int], Optional[int]]] = None


# ---- areas ------------------------------------------------------------------


def area_key(text: str) -> str:
    """An area as typed (`1` or `0.0.0.1`) → dotted."""
    return text if "." in text else str(IPv4Address(int(text)))


def area_text(cfg: "IosConfig", dotted: str) -> str:
    """An area the way IOS shows it: as first typed."""
    return cfg.area_forms.get(dotted, str(int(IPv4Address(dotted))))


def note_area(cfg: "IosConfig", typed: str) -> str:
    dotted = area_key(typed)
    cfg.area_forms.setdefault(dotted, typed if "." in typed else str(int(typed)))
    return dotted


# ---- which interfaces run OSPF ---------------------------------------------------


def iface_area(ospf: IosOspf, i: "IosIface") -> tuple[Optional[str], str]:
    """The area an interface is in, and how it got there: "Interface
    Attached" (`ip ospf area`) or "Network Statement"."""
    if i.ospf.area is not None and i.ospf.pid == ospf.pid:
        return i.ospf.area, "Interface Attached"
    if i.primary is None:
        return None, ""
    hits = [n for n in ospf.networks if n.matches(i.primary.ip)]
    if not hits:
        return None, ""
    best = max(hits, key=lambda n: n.specificity)
    return best.area, "Network Statement"


def attached(cfg: "IosConfig") -> list[tuple[str, str]]:
    """(interface, area) for every interface OSPF runs on, in the order IOS
    attaches them after a process restart: `ip ospf area` interfaces in
    configuration order, then each network statement's matches (ports by
    slot, then loopbacks)."""
    from .ios_config import sort_key

    ospf = cfg.ospf
    if ospf is None:
        return []
    out: dict[str, str] = {}
    names = sorted(cfg.interfaces, key=sort_key)
    for name in names:
        i = cfg.interfaces[name]
        if i.ospf.area is not None and i.ospf.pid == ospf.pid and i.primary is not None:
            out[name] = i.ospf.area
    ports_first = sorted(names, key=lambda n: (n.startswith("Loopback"), sort_key(n)))
    for n in ospf.networks:  # as typed; `show run` sorts them
        for name in ports_first:
            i = cfg.interfaces[name]
            if name in out or i.primary is None:
                continue
            area, how = iface_area(ospf, i)
            if how == "Network Statement" and n.matches(i.primary.ip) and area == n.area:
                out[name] = area
    return list(out.items())


def is_passive(ospf: IosOspf, name: str) -> bool:
    if ospf.passive_default:
        return name not in ospf.active
    return name in ospf.passive


def cost(ospf: IosOspf, i: "IosIface") -> int:
    if i.ospf.cost is not None:
        return i.ospf.cost
    kind = next((k for k in BANDWIDTH if i.name.startswith(k)), "FastEthernet")
    return max(1, ospf.reference * 1000 // BANDWIDTH[kind])


def to_model(cfg: "IosConfig") -> Optional[OspfConfig]:
    """The configuration's OSPF as the Simulator's OspfConfig."""
    ospf = cfg.ospf
    if ospf is None:
        return None
    ifaces: dict[str, OspfIface] = {}
    for name, area in attached(cfg):
        i = cfg.interfaces[name]
        hello = i.ospf.hello or 10
        dead = i.ospf.dead or hello * 4
        ifaces[name] = OspfIface(
            area=area,
            cost=cost(ospf, i),
            priority=1 if i.ospf.priority is None else i.ospf.priority,
            hello=hello,
            dead=dead,
            network="point-to-point" if i.ospf.network == "point-to-point" else None,
            passive=is_passive(ospf, name),
            mtu_ignore=i.ospf.mtu_ignore,
            loopback_subnet=i.loopback and i.ospf.network == "point-to-point",
        )
    areas: dict[str, OspfArea] = {}
    for a in {o.area for o in ifaces.values()} | set(ospf.areas):
        ac = ospf.areas.get(a, AreaCfg())
        ranges = [OspfRange(p, c, adv) for p, (adv, c) in ac.ranges.items()]
        areas[a] = OspfArea(ac.kind, ac.no_summary, ranges)
    default = None
    if ospf.default_originate:
        always, metric, mtype = ospf.default_originate
        default = (always, 1 if metric is None else metric, 2 if mtype is None else mtype)
    return OspfConfig(
        router_id=ospf.router_id,
        interfaces=ifaces,
        areas=areas,
        redistribute=frozenset(ospf.redistribute),
        classful_only=frozenset(k for k, subnets in ospf.redistribute.items() if not subnets),
        default_originate=default,
        mtu_exstart=True,
        default_tag=1,
        lls=True,
    )
