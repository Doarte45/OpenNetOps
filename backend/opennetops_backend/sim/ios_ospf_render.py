"""OSPF in a simulated IOS router's configuration text: the interfaces'
`ip ospf` lines and the `router ospf` block, as `show running-config`
prints them (tests/fixtures/ios-ospf-real.json) and as they are stored."""

from __future__ import annotations

from typing import TYPE_CHECKING

from .ios_ospf import IfOspf, IosOspf, area_text

if TYPE_CHECKING:
    from .ios_config import IosConfig


def iface_ospf_lines(cfg: "IosConfig", o: IfOspf) -> list[str]:
    """An interface's `ip ospf` lines, in the order IOS prints them."""
    out = []
    if o.network:
        out.append(f" ip ospf network {o.network}")
    if o.dead is not None:
        out.append(f" ip ospf dead-interval {o.dead}")
    if o.hello is not None:
        out.append(f" ip ospf hello-interval {o.hello}")
    if o.priority is not None and o.network != "point-to-point":
        out.append(f" ip ospf priority {o.priority}")
    if o.mtu_ignore:
        out.append(" ip ospf mtu-ignore")
    if o.area is not None:
        out.append(f" ip ospf {o.pid} area {area_text(cfg, o.area)}")
    if o.cost is not None:
        out.append(f" ip ospf cost {o.cost}")
    return out


def _area_lines(cfg: "IosConfig", ospf: IosOspf) -> list[str]:
    out = []
    for dotted in sorted(ospf.areas, key=lambda a: tuple(int(x) for x in a.split("."))):
        ac = ospf.areas[dotted]
        a = area_text(cfg, dotted)
        if ac.kind != "normal":
            out.append(f" area {a} {ac.kind}{' no-summary' if ac.no_summary else ''}")
        for prefix, (advertise, cost) in sorted(ac.ranges.items(), key=lambda r: (int(r[0].network_address), r[0].prefixlen)):
            tail = " not-advertise" if not advertise else f" cost {cost}" if cost is not None else ""
            out.append(f" area {a} range {prefix.network_address} {prefix.netmask}{tail}")
    return out


def _passive_lines(ospf: IosOspf) -> list[str]:
    from .ios_config import sort_key

    if ospf.passive_default:
        return [" passive-interface default"] + [
            f" no passive-interface {n}" for n in sorted(ospf.active, key=sort_key)
        ]
    return [f" passive-interface {n}" for n in sorted(ospf.passive, key=sort_key)]


def _network_lines(cfg: "IosConfig", networks: list) -> list[str]:
    return [f" network {n.address} {n.wildcard} area {area_text(cfg, n.area)}" for n in networks]


def router_lines(cfg: "IosConfig", stored: bool = False) -> list[str]:
    """The `router ospf` block. Stored, the network statements keep the
    order they were typed in, which decides how interfaces attach."""
    ospf = cfg.ospf
    if ospf is None:
        return []
    out = [f"router ospf {ospf.pid}"]
    if ospf.router_id is not None:
        out.append(f" router-id {ospf.router_id}")
    if ospf.reference != 100:
        out.append(f" auto-cost reference-bandwidth {ospf.reference}")
    out += _area_lines(cfg, ospf)
    for proto in ("connected", "static"):
        if proto in ospf.redistribute:
            out.append(f" redistribute {proto}{' subnets' if ospf.redistribute[proto] else ''}")
    out += _passive_lines(ospf)
    networks = ospf.networks if stored else sorted(ospf.networks, key=lambda n: (int(n.address), int(n.wildcard)))
    out += _network_lines(cfg, networks)
    if ospf.default_originate is not None:
        always, metric, mtype = ospf.default_originate
        line = " default-information originate"
        line += " always" if always else ""
        line += f" metric {metric}" if metric is not None else ""
        line += f" metric-type {mtype}" if mtype is not None else ""
        out.append(line)
    return out
