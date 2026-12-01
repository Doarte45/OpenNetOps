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


@dataclass(frozen=True)
class StaticRoute:
    prefix: IPv4Network
    next_hop: Optional[IPv4Address] = None
    iface: Optional[str] = None
    blackhole: bool = False


@dataclass
class DeviceState:
    hostname: str
    interfaces: dict[str, Iface] = field(default_factory=dict)
    static_routes: list[StaticRoute] = field(default_factory=list)
    # Routers forward; hosts (a VPCS) drop traffic that isn't for them.
    forwarding: bool = True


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
