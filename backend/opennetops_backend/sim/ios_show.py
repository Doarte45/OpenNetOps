"""A simulated Cisco 7200's show commands, printed the way IOS 15.2 prints
them (tests/fixtures/ios-real.json)."""

from __future__ import annotations

import hashlib
from ipaddress import IPv4Address, IPv4Network
from typing import TYPE_CHECKING, Optional

from . import ios_text as T
from .ios_config import PORTS, IosConfig, sort_key
from .ios_render import config_bytes, interface_config, running_config
from .model import Route

if TYPE_CHECKING:
    from . import World
    from .network import Network
    from .ospf_routes import OspfRoute

UPTIME = "00:05:00"  # a route's age; nothing in the model ages

# Where each port's MAC address sits in the router's block.
_MAC_OFFSET = {p: o for p, o in zip(PORTS, (0x00, 0x1C, 0x1D, 0x38, 0x39, 0x54), strict=True)}


def mac(device: str, iface: str) -> str:
    """ca<NN>.<XXXX>.<port>, as Dynamips numbers them; NN and XXXX derive
    from the Device's name."""
    h = hashlib.sha256(device.encode()).digest()
    return f"ca{h[0] % 100:02d}.{h[1]:02x}{h[2]:02x}.{_MAC_OFFSET.get(iface, 0):04x}"


def status(net: "Network", device: str, name: str) -> tuple[str, str]:
    i = net.states[device].interfaces[name]
    if not i.admin_up:
        return "administratively down", "down"
    return ("up", "up") if net.oper_up(device, i) else ("down", "down")


# ---- interfaces ----------------------------------------------------------------


def ip_interface_brief(cfg: IosConfig, net: "Network", device: str) -> str:
    rows = ["Interface              IP-Address      OK? Method Status                Protocol"]
    for name in sorted(cfg.interfaces, key=_brief_order):
        i = cfg.interfaces[name]
        st, proto = status(net, device, name)
        addr, method = (str(i.addresses[0].ip), "manual") if i.addresses else ("unassigned", "unset")
        rows.append(f"{name:<23}{addr:<16}YES {method:<7}{st:<22}{proto:<8}")
    return "\n".join(rows)


def _brief_order(name: str) -> tuple:
    """`show ip interface brief` lists the ports first, loopbacks last."""
    k = sort_key(name)
    return (1 - k[0], k[1])


def interfaces(cfg: IosConfig, net: "Network", device: str, only: Optional[str] = None) -> str:
    names = [only] if only else sorted(cfg.interfaces, key=_brief_order)
    return "\n".join(_interface(cfg, net, device, n) for n in names)


def _interface(cfg: IosConfig, net: "Network", device: str, name: str) -> str:
    i = cfg.interfaces[name]
    st, proto = status(net, device, name)
    if i.loopback:
        text = T.IFACE_LO
    elif name == "FastEthernet0/0":
        text = T.IFACE_FA0
    elif name.startswith("Gigabit"):
        text = T.IFACE_GI
    else:
        text = T.IFACE_FA
    text = text.replace("{name}", name).replace("{status}", st).replace("{proto}", proto)
    text = text.replace("{mac}", mac(device, name))
    lines = text.split("\n")
    extra = []
    if i.description:
        extra.append(f"  Description: {i.description}")
    if i.addresses:
        a = i.addresses[0]
        extra.append(f"  Internet address is {a.ip}/{a.network.prefixlen}")
    return "\n".join(lines[:2] + extra + lines[2:])


def ip_interface(cfg: IosConfig, net: "Network", device: str, only: Optional[str] = None) -> str:
    names = [only] if only else sorted(cfg.interfaces, key=_brief_order)
    out = []
    for name in names:
        i = cfg.interfaces[name]
        st, proto = status(net, device, name)
        if not i.addresses:
            out.append(f"{name} is {st}, line protocol is {proto}\n  Internet protocol processing disabled")
            continue
        a, *sec = i.addresses
        text = T.IP_IFACE.replace("{name}", name).replace("{status}", st).replace("{proto}", proto)
        text = text.replace("{addresses}", f"  Internet address is {a.ip}/{a.network.prefixlen}\n")
        text = text.replace("{secondaries}", "".join(f"  Secondary address {s.ip}/{s.network.prefixlen}\n" for s in sec))
        mtu = i.ip_mtu or (1514 if i.loopback else 1500)
        out.append(text.replace("{mtu}", str(mtu)))
    return "\n".join(out)


# ---- routes ----------------------------------------------------------------------


def _classful(addr: IPv4Address) -> int:
    first = int(addr) >> 24
    return 8 if first < 128 else 16 if first < 192 else 24


def _major(prefix: IPv4Network) -> IPv4Network:
    return IPv4Network((int(prefix.network_address) & ~((1 << (32 - _classful(prefix.network_address))) - 1), _classful(prefix.network_address)))


def ios_routes(net: "Network", device: str, kinds: Optional[set[str]] = None) -> list[Route]:
    """The routes IOS shows: selected ones, no local route that repeats a
    connected /32 (a loopback's address)."""
    routes = [r for r in net.routes(device) if r.selected and r.kind != "K"]
    connected = {r.prefix for r in routes if r.kind == "C"}
    routes = [r for r in routes if not (r.kind == "L" and r.prefix in connected)]
    return [r for r in routes if kinds is None or r.kind in kinds]


def ospf_routes(net: "Network", device: str) -> dict[IPv4Network, tuple["OspfRoute", bool]]:
    """The device's OSPF routes by prefix, each with whether it was learned
    inside an NSSA (IOS shows such externals as N1/N2)."""
    view = net.ospf()
    r = view.routers.get(device)
    out = {}
    for o in view.routes.get(device, []):
        kind = r.cfg.areas[o.area].kind if r and o.area in r.cfg.areas else "normal"
        out[o.prefix] = (o, kind == "nssa")
    return out


def _code(r: Route, nssa: bool = False) -> str:
    code = r.kind
    if r.kind == "O" and r.ospf_path == "inter" and not r.blackhole:
        code = "O IA"
    elif r.kind == "O" and r.ospf_path in ("E1", "E2"):
        code = f"O {'N' if nssa else 'E'}{r.ospf_path[1]}"
    if r.prefix.prefixlen == 0 and r.kind not in ("C", "L"):
        code = code[0] + "*" + code[2:] if len(code) > 1 else code + "*"
    return code


def _hops(r: Route) -> list:
    """IOS lists an OSPF route's equal-cost next hops highest address first."""
    if r.kind != "O":
        return list(r.nexthops)
    return sorted(r.nexthops, key=lambda h: int(h.gateway) if h.gateway else -1, reverse=True)


def _route_lines(r: Route, label: str, indent: int, named: frozenset = frozenset(), nssa: bool = False) -> list[str]:
    head = f"{_code(r, nssa):<{indent}}{label}"
    if r.kind in ("C", "L"):
        return [f"{head} is directly connected, {r.nexthops[0].iface}"]
    if r.blackhole:
        if r.kind == "O":  # an ABR's area range
            return [f"{head} is a summary, {UPTIME}, Null0"]
        return [f"{head} is directly connected, Null0"]
    dist = f"[{r.distance}/{r.metric}]"
    lines = []
    for n, h in enumerate(_hops(r)):
        if h.gateway is None:
            lines.append(f"{head} is directly connected, {h.iface}")
            continue
        # A static route names its interface only when configured with one.
        if r.kind == "O":
            via = f"{dist} via {h.gateway}, {UPTIME}, {h.iface}"
        else:
            via = f"{dist} via {h.gateway}" + (f", {h.iface}" if (r.prefix, h.gateway) in named else "")
        lines.append(f"{head} {via}" if n == 0 else " " * (len(head) + 1) + via)
    return lines


def gateway_line(routes: list[Route]) -> str:
    default = next((r for r in routes if r.prefix.prefixlen == 0), None)
    if default is None:
        return "Gateway of last resort is not set"
    hop = next((h.gateway for h in _hops(default) if h.gateway), None)
    return f"Gateway of last resort is {hop or '0.0.0.0'} to network 0.0.0.0"


def ip_route(cfg: IosConfig, net: "Network", device: str, kinds: Optional[set[str]] = None) -> str:
    named = frozenset((r.prefix, r.next_hop) for r in cfg.routes if r.iface and r.next_hop)
    every = ios_routes(net, device)
    nssa = {p for p, (_, n) in ospf_routes(net, device).items() if n}
    out = [T.ROUTE_CODES, "", gateway_line(every), ""]
    # A group's header counts the whole table, whatever is shown.
    groups: dict[IPv4Network, list[Route]] = {}
    for r in every:
        major = _major(r.prefix) if r.prefix.prefixlen >= _classful(r.prefix.network_address) else r.prefix
        groups.setdefault(major, []).append(r)
    for major in sorted(groups, key=lambda n: (int(n.network_address), n.prefixlen)):
        rs = sorted(groups[major], key=lambda r: (int(r.prefix.network_address), r.prefix.prefixlen))
        shown = [r for r in rs if kinds is None or r.kind in kinds]
        if not shown:
            continue
        if len(rs) == 1 and rs[0].prefix == major or major.prefixlen < _classful(major.network_address) or major.prefixlen == 0:
            for r in shown:
                out += _route_lines(r, str(r.prefix), 6, named, r.prefix in nssa)
            continue
        masks = {r.prefix.prefixlen for r in rs}
        n = len({r.prefix for r in rs})
        if len(masks) == 1:
            out.append(f"      {major.network_address}/{rs[0].prefix.prefixlen} is subnetted, {n} subnets")
            for r in shown:
                out += _route_lines(r, str(r.prefix.network_address), 9, named, r.prefix in nssa)
        else:
            out.append(f"      {major} is variably subnetted, {n} subnets, {len(masks)} masks")
            for r in shown:
                out += _route_lines(r, str(r.prefix), 9, named, r.prefix in nssa)
    return "\n".join(out)


def ip_route_entry(cfg: IosConfig, net: "Network", device: str, addr: str, mask: Optional[str]) -> str:
    routes = ios_routes(net, device)
    if mask is not None:
        try:
            want = IPv4Network(f"{addr}/{mask}")
        except ValueError:
            return "%Inconsistent address and mask"
        hits = [r for r in routes if r.prefix == want]
        if not hits:
            return "% Subnet not in table"
        r = hits[0]
    else:
        a = IPv4Address(addr)
        hits = [r for r in routes if a in r.prefix and r.prefix.prefixlen > 0]
        if not hits:
            known = any(_major(r.prefix) == _major(IPv4Network(f"{a}/32")) for r in routes if r.prefix.prefixlen)
            return "% Subnet not in table" if known else "% Network not in table"
        r = max(hits, key=lambda r: r.prefix.prefixlen)
    out = [f"Routing entry for {r.prefix}"]
    if r.kind == "O":
        return "\n".join(out + _ospf_entry(cfg, net, device, r))
    if r.kind in ("C", "L"):
        via = "(connected)" if r.kind == "L" else "(connected, via interface)"
        out.append(f'  Known via "connected", distance 0, metric 0 {via}')
    else:
        proto = {"S": "static", "O": "ospf 1"}.get(r.kind, r.kind)
        cand = ", candidate default path" if r.prefix.prefixlen == 0 else ""
        out.append(f'  Known via "{proto}", distance {r.distance}, metric {r.metric}{cand}')
    out.append("  Routing Descriptor Blocks:")
    for n, h in enumerate(r.nexthops or ()):
        star = "*" if n == 0 else " "
        if h.gateway is None:
            out.append(f"  {star} directly connected, via {h.iface}")
        else:
            out.append(f"  {star} {h.gateway}" + (f", via {h.iface}" if r.kind == "O" else ""))
        out.append(f"      Route metric is {r.metric}, traffic share count is 1")
    if r.blackhole:
        out += ["  * directly connected, via Null0", "      Route metric is 0, traffic share count is 1"]
    return "\n".join(out)


def _ospf_entry(cfg: IosConfig, net: "Network", device: str, r: Route) -> list[str]:
    o, nssa = ospf_routes(net, device)[r.prefix]
    pid = cfg.ospf.pid if cfg.ospf else 1
    kind = {"intra": "intra area", "inter": "inter area"}.get(o.path)
    if kind is None:
        kind = f"{'NSSA ' if nssa else ''}extern {o.path[1]}" + (f", forward metric {o.forward}" if o.path == "E2" else "")
    cand = ", candidate default path" if r.prefix.prefixlen == 0 else ""
    out = [f'  Known via "ospf {pid}", distance {r.distance}, metric {r.metric}{cand}, type {kind}']
    hops = [h for h in _hops(r) if h.gateway is not None]
    if hops:
        out.append(f"  Last update from {hops[0].gateway} on {hops[0].iface}, {UPTIME} ago")
    out.append("  Routing Descriptor Blocks:")
    if r.blackhole:
        return out + ["  * directly connected, via Null0", "      Route metric is 0, traffic share count is 1"]
    for n, h in enumerate(hops):
        star = "*" if n == len(hops) - 1 else " "
        origin = o.origins.get((h.iface, h.gateway), IPv4Address(0))
        out.append(f"  {star} {h.gateway}, from {origin}, {UPTIME} ago, via {h.iface}")
        out.append(f"      Route metric is {r.metric}, traffic share count is 1")
    return out


# ---- neighbours ----------------------------------------------------------------


def arp(world: "World", cfg: IosConfig, device: str) -> str:
    net = world.network()
    rows: list[tuple[int, str]] = []
    for name in sorted(cfg.interfaces, key=sort_key):
        i = cfg.interfaces[name]
        if i.loopback or not i.addresses or not net.oper_up(device, net.states[device].interfaces[name]):
            continue
        for a in i.addresses:
            rows.append((int(a.ip), _arp_row(a.ip, "-", mac(device, name), name)))
        for peer, port in net.peers(device, name):
            st = net.states.get(peer)
            pi = st.interfaces.get(port) if st else None
            if pi is None or not net.oper_up(peer, pi):
                continue
            for pa in pi.addresses:
                if any(pa.ip in a.network for a in i.addresses):
                    rows.append((int(pa.ip), _arp_row(pa.ip, "0", _peer_mac(world, peer, port), name)))
    rows.sort()
    head = "Protocol  Address          Age (min)  Hardware Addr   Type   Interface"
    return "\n".join([head] + [r for _, r in rows])


def _arp_row(ip: IPv4Address, age: str, hw: str, iface: str) -> str:
    return f"Internet  {str(ip):<15}{age:>10}   {hw:<14}  ARPA   {iface}"


def _peer_mac(world: "World", device: str, iface: str) -> str:
    """A neighbour's MAC address in IOS's dotted form."""
    raw = world.front_end(device).mac(world, device, iface)
    if "." in raw:
        return raw
    hexes = raw.replace(":", "").lower()
    return f"{hexes[0:4]}.{hexes[4:8]}.{hexes[8:12]}"


def _short(name: str) -> str:
    """`Fas 0/0`, as CDP abbreviates interfaces."""
    for long, short in (("FastEthernet", "Fas"), ("GigabitEthernet", "Gig")):
        if name.startswith(long):
            return f"{short} {name[len(long):]}"
    return name


def cdp_neighbors(world: "World", device: str, only: Optional[str], detail: bool) -> str:
    net = world.network()
    entries = []
    cfg: IosConfig = world.tree(device)
    for name in sorted(cfg.interfaces, key=sort_key, reverse=True):
        if only and name != only:
            continue
        mine = net.states[device].interfaces[name]
        if mine.loopback or not net.oper_up(device, mine):
            continue
        for peer, port in net.peers(device, name):
            if peer not in net.states or world.vendor(peer) != "cisco_ios":
                continue
            pi = net.states[peer].interfaces.get(port)
            if pi is None or not net.oper_up(peer, pi):
                continue
            pcfg: IosConfig = world.tree(peer)
            dev_id = net.states[peer].hostname + (f".{pcfg.domain}" if pcfg.domain else "")
            entries.append((name, peer, port, dev_id, [a.ip for a in pi.addresses]))
    if detail:
        return "\n".join(_cdp_detail(e) for e in entries)
    rows = [T.CDP_HEADER]
    for name, _, port, dev_id, _ in entries:
        if len(dev_id) > 16:
            rows.append(dev_id)
            dev_id = ""
        rows.append(f"{dev_id:<17}{_short(name):<18}{'150':<18}R    7206VXR   {_short(port)}")
    return "\n".join(rows)


def _cdp_detail(e) -> str:
    name, _, port, dev_id, addrs = e
    lines = ["-------------------------", f"Device ID: {dev_id}", "Entry address(es): "]
    lines += [f"  IP address: {a}" for a in addrs]
    lines += [
        "Platform: Cisco 7206VXR,  Capabilities: Router ",
        f"Interface: {name},  Port ID (outgoing port): {port}",
        "Holdtime : 150 sec",
        "",
        "Version :",
        *T.VERSION.split("\n")[:4],
        "",
        "advertisement version: 2",
        "Duplex: full",
        "Management address(es): ",
    ]
    lines += [f"  IP address: {a}" for a in addrs[:1]]
    return "\n".join(lines) + "\n"


# ---- the rest ----------------------------------------------------------------------


def version(host: str) -> str:
    return T.VERSION.replace("{host}", host).replace("{uptime}", "1 hour, 0 minutes").rstrip("\n")


def show_running(cfg: IosConfig, host: str) -> str:
    body = running_config(cfg, host)
    return f"Building configuration...\n\nCurrent configuration : {config_bytes(body)} bytes\n{body}"


def show_startup(cfg: IosConfig, host: str) -> str:
    body = running_config(cfg, host)
    return f"Using {config_bytes(body) - 1} out of 522232 bytes\n{body}"


def show_running_interface(cfg: IosConfig, name: str) -> str:
    return interface_config(cfg, name)
