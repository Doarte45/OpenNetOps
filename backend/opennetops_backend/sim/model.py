"""The Simulator's vendor-neutral model of one Device: what every dialect
front end parses its configuration into, and what the network is built from."""

from __future__ import annotations

from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Interface, IPv4Network
from typing import Optional


@dataclass
class Iface:
    name: str
    addresses: list[IPv4Interface] = field(default_factory=list)
    admin_up: bool = True
    description: str = ""
    loopback: bool = False
    mtu: int = 1500


@dataclass(frozen=True)
class StaticRoute:
    prefix: IPv4Network
    next_hop: Optional[IPv4Address] = None
    iface: Optional[str] = None
    blackhole: bool = False
    # Administrative distance: of two routes to the same prefix, the lower
    # one is used.
    distance: int = 1


@dataclass(frozen=True)
class OspfIface:
    """OSPF on one interface. `area` is dotted (0.0.0.1)."""

    area: str
    cost: Optional[int] = None  # None: derived from the interface's bandwidth
    priority: int = 1
    hello: int = 10
    dead: int = 40
    network: Optional[str] = None  # "point-to-point", or None for the default
    passive: bool = False
    mtu_ignore: bool = False
    # A loopback advertises its subnet instead of a host route (IOS, with
    # `ip ospf network point-to-point`).
    loopback_subnet: bool = False


@dataclass(frozen=True)
class OspfRange:
    prefix: IPv4Network
    cost: Optional[int] = None
    advertise: bool = True


@dataclass
class OspfArea:
    kind: str = "normal"  # "normal", "stub" or "nssa"
    no_summary: bool = False
    ranges: list[OspfRange] = field(default_factory=list)


@dataclass
class OspfConfig:
    router_id: Optional[IPv4Address] = None
    # Interface name → its OSPF settings, for every interface OSPF runs on
    # (named directly, or matched by an area's network statement).
    interfaces: dict[str, OspfIface] = field(default_factory=dict)
    areas: dict[str, OspfArea] = field(default_factory=dict)
    redistribute: frozenset[str] = frozenset()  # "connected", "static"
    # Of those, the ones that take only classful networks (IOS without
    # `subnets`).
    classful_only: frozenset[str] = frozenset()
    # An MTU mismatch leaves this router in ExStart even when it is the end
    # whose packets were refused (IOS); FRR moves on to Exchange.
    mtu_exstart: bool = False
    # default-information originate: (always, metric, metric-type), or None.
    default_originate: Optional[tuple[bool, int, int]] = None
    # The route tag on that default (IOS tags it 1; FRR 0).
    default_tag: int = 0
    # Hellos carry link-local signalling, the L-bit neighbours see (IOS).
    lls: bool = False


@dataclass
class DeviceState:
    hostname: str
    interfaces: dict[str, Iface] = field(default_factory=dict)
    static_routes: list[StaticRoute] = field(default_factory=list)
    # Routers forward; hosts (a VPCS) drop traffic that isn't for them.
    forwarding: bool = True
    ospf: Optional[OspfConfig] = None
    # An interface that is up has carrier even with no Link (Dynamips ports
    # never lose it), instead of only when linked.
    carrier_unlinked: bool = False
    # A static route's next hop may resolve through the default route (FRR
    # does; IOS doesn't).
    resolve_via_default: bool = True


@dataclass(frozen=True)
class NextHop:
    """Where a route sends traffic. `gateway` is the next-hop address as
    configured (None when the route points at an interface); a recursive
    next hop was resolved through another route, which forwards to `via`."""

    gateway: Optional[IPv4Address]
    iface: Optional[str]
    recursive: bool = False
    via: Optional[IPv4Address] = None
    # Forwards exactly like an earlier next hop of the same route.
    dup: bool = False

    @property
    def forward_to(self) -> Optional[IPv4Address]:
        return self.via if self.recursive else self.gateway


@dataclass(frozen=True)
class Route:
    """One entry of a Device's routing table."""

    prefix: IPv4Network
    kind: str  # "C" connected, "L" local, "S" static, "K" kernel (link down)
    distance: int
    nexthops: tuple[NextHop, ...] = ()
    blackhole: bool = False
    # Usable for forwarding. A connected network on an interface with no
    # carrier stays in the table as an inactive kernel route.
    active: bool = True
    # Won selection for its prefix.
    selected: bool = False
    # OSPF routes: the metric shown, and the path type ("intra", "inter",
    # "E1", "E2").
    metric: int = 0
    ospf_path: str = ""
