"""VyOS `protocols ospf` for the Simulator: the part of the config schema
it understands, and the vendor-neutral OspfConfig it describes."""

from __future__ import annotations

import ipaddress
import re
from typing import Callable, Optional

from .model import Iface, OspfArea, OspfConfig, OspfIface, OspfRange
from .vyos_config import (
    OUT_OF_RANGE,
    SEP,
    UNSUPPORTED,
    ConfigTree,
    Tag,
    Token,
    Val,
    _iface,
    _ipv4_net,
)


def _area_id(v: str) -> Optional[str]:
    """An area as typed (`1` or `0.0.0.1`) → dotted, or None if invalid."""
    if re.fullmatch(r"\d+", v) and int(v) < 2**32:
        return str(ipaddress.IPv4Address(int(v)))
    try:
        return str(ipaddress.IPv4Address(v))
    except ValueError:
        return None


def _area(v: str) -> Optional[str]:
    if _area_id(v):
        return None
    return f"Error: {v} is not a valid IP address\n  \n  '{v}' is not a valid number{SEP}Invalid value"


def _rid(v: str) -> Optional[str]:
    try:
        ipaddress.IPv4Address(v)
        return None
    except ValueError:
        return f"{v} is not a valid IPv4 address"


def _int(lo: int, hi: int) -> Callable[[str], Optional[str]]:
    def check(v: str) -> Optional[str]:
        return None if re.fullmatch(r"\d+", v) and lo <= int(v) <= hi else OUT_OF_RANGE + SEP + "Invalid value"
    return check


def _network_type(v: str) -> Optional[str]:
    if v in ("broadcast", "point-to-point"):
        return None
    if v in ("non-broadcast", "point-to-multipoint"):
        return UNSUPPORTED
    return SEP + "Must be broadcast, non-broadcast, point-to-multipoint or point-to-point"


def _metric_type(v: str) -> Optional[str]:
    return None if v in ("1", "2") else SEP + "Invalid value"


OSPF = ("protocols", "ospf")
AREA = OSPF + ("area", Tag(_area))
IFACE = OSPF + ("interface", Tag(_iface))
ORIGINATE = OSPF + ("default-information", "originate")

OSPF_SCHEMA: list[tuple[Token, ...]] = [
    OSPF + ("parameters", "router-id", Val(_rid)),
    AREA + ("network", Val(_ipv4_net, multi=True)),
    AREA + ("area-type", "stub"),
    AREA + ("area-type", "stub", "no-summary"),
    AREA + ("area-type", "nssa"),
    AREA + ("area-type", "nssa", "no-summary"),
    AREA + ("range", Tag(_ipv4_net)),
    AREA + ("range", Tag(_ipv4_net), "cost", Val(_int(0, 16777215))),
    AREA + ("range", Tag(_ipv4_net), "not-advertise"),
    IFACE + ("area", Val(_area)),
    IFACE + ("cost", Val(_int(1, 65535))),
    IFACE + ("priority", Val(_int(0, 255))),
    IFACE + ("hello-interval", Val(_int(1, 65535))),
    IFACE + ("dead-interval", Val(_int(1, 65535))),
    IFACE + ("network", Val(_network_type)),
    IFACE + ("passive",),
    IFACE + ("mtu-ignore",),
    OSPF + ("redistribute", "connected"),
    OSPF + ("redistribute", "static"),
    ORIGINATE,
    ORIGINATE + ("always",),
    ORIGINATE + ("metric", Val(_int(0, 16777214))),
    ORIGINATE + ("metric-type", Val(_metric_type)),
]


def to_ospf(tree: ConfigTree, ifaces: dict[str, Iface]) -> Optional[OspfConfig]:
    """The OSPF a VyOS configuration describes, or None if it has none."""
    if not tree.has(OSPF):
        return None
    cfg = OspfConfig()
    rid = tree.value(OSPF + ("parameters", "router-id"))
    cfg.router_id = ipaddress.IPv4Address(rid) if rid else None

    networks: list[tuple[ipaddress.IPv4Network, str]] = []
    for typed in tree.values(OSPF + ("area",)):
        area_id = _area_id(typed)
        assert area_id is not None
        base = OSPF + ("area", typed)
        area = cfg.areas.setdefault(area_id, OspfArea())
        for kind in ("stub", "nssa"):
            if tree.has(base + ("area-type", kind)):
                area.kind = kind
                area.no_summary = tree.has(base + ("area-type", kind, "no-summary"))
        for prefix in tree.values(base + ("range",)):
            r = base + ("range", prefix)
            cost = tree.value(r + ("cost",))
            area.ranges.append(
                OspfRange(ipaddress.IPv4Network(prefix), int(cost) if cost else None, not tree.has(r + ("not-advertise",)))
            )
        networks += [(ipaddress.IPv4Network(n), area_id) for n in tree.values(base + ("network",))]

    for name, iface in ifaces.items():
        base = OSPF + ("interface", name)
        typed = tree.value(base + ("area",))
        area_id = _area_id(typed) if typed else next(
            (a for net, a in networks for addr in iface.addresses if addr.ip in net), None
        )
        if area_id is None:
            continue
        cfg.areas.setdefault(area_id, OspfArea())

        def num(leaf: str, default: Optional[int], base: tuple = base) -> Optional[int]:
            v = tree.value(base + (leaf,))
            return int(v) if v else default

        cfg.interfaces[name] = OspfIface(
            area=area_id,
            cost=num("cost", None),
            priority=num("priority", 1) or 0,
            hello=num("hello-interval", 10) or 10,
            dead=num("dead-interval", 40) or 40,
            network=tree.value(base + ("network",)),
            passive=tree.has(base + ("passive",)),
            mtu_ignore=tree.has(base + ("mtu-ignore",)),
        )

    cfg.redistribute = frozenset(k for k in ("connected", "static") if tree.has(OSPF + ("redistribute", k)))
    if tree.has(ORIGINATE):
        metric = tree.value(ORIGINATE + ("metric",))
        mtype = tree.value(ORIGINATE + ("metric-type",))
        cfg.default_originate = (tree.has(ORIGINATE + ("always",)), int(metric) if metric else 1, int(mtype or 2))
    return cfg
