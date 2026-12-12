"""VyOS `show` output for a Simulated device, matching VyOS rolling
2026.02 (FRR 10). The real output these are checked against is in
app/src/stateCheck/fixtures/vyos-real/."""

from __future__ import annotations

import hashlib
import ipaddress
import json
from typing import Optional

from .model import Iface, NextHop, Route
from .network import Network

UPTIME = "00:05:00"  # FRR's route age column; nothing in the model ages
VERSION = "2026.02.12-0026-rolling"


def mac(device: str, iface: Iface) -> str:
    """A stable, GNS3-looking MAC address for an interface."""
    if iface.loopback:
        return "00:00:00:00:00:00"
    h = hashlib.sha1(device.encode()).digest()
    idx = int(iface.name[3:]) if iface.name[3:].isdigit() else 0
    return f"0c:{h[0]:02x}:{h[1]:02x}:{h[2]:02x}:00:{idx:02x}"


def _link_local(mac_addr: str) -> str:
    b = [int(x, 16) for x in mac_addr.split(":")]
    eui = [b[0] ^ 0x02, b[1], b[2], 0xFF, 0xFE, b[3], b[4], b[5]]
    return str(ipaddress.IPv6Address(bytes([0xFE, 0x80] + [0] * 6 + eui)))


# ---- show interfaces -------------------------------------------------------


def _state(net: Network, device: str, i: Iface) -> str:
    state = "A" if not i.admin_up else "u"
    # An admin-down interface has no carrier, whatever its Link.
    link = "u" if i.loopback or (i.admin_up and net.linked(device, i.name)) else "D"
    return f"{state}/{link}"


def show_interfaces(net: Network, device: str) -> str:
    """`show interfaces`: a table whose columns are at least their header's
    width plus two (Python tabulate's layout)."""
    header = ["Interface", "IP Address", "MAC", "VRF", "MTU", "S/L", "Description"]
    rows: list[list[str]] = []
    for i in net.states[device].interfaces.values():
        addrs = [str(a) for a in i.addresses] + (["::1/128"] if i.loopback else [])
        mtu = "65536" if i.loopback else str(i.mtu)
        rows.append([i.name, addrs[0] if addrs else "-", mac(device, i), "default", mtu,
                     _state(net, device, i), i.description])
        rows.extend(["", a, "", "", "", "", ""] for a in addrs[1:])
    widths = [max([len(h) + 2] + [len(r[c]) for r in rows]) for c, h in enumerate(header)]

    def line(cells: list[str]) -> str:
        return "  ".join(
            c.rjust(w) if n == 4 else c.ljust(w) for n, (c, w) in enumerate(zip(cells, widths, strict=True))
        ).rstrip()

    out = [line(header), "  ".join("-" * w for w in widths)] + [line(r) for r in rows]
    return "Codes: S - State, L - Link, u - Up, D - Down, A - Admin Down\n" + "\n".join(out)


def show_interfaces_ethernet(net: Network, device: str) -> str:
    """`show interfaces ethernet`, which still prints the older fixed layout."""
    out = [
        "Codes: S - State, L - Link, u - Up, D - Down, A - Admin Down",
        f"{'Interface':<17}{'IP Address':<34}{'S/L':<5}Description",
        f"{'---------':<17}{'----------':<34}{'---':<5}-----------",
    ]
    for i in net.states[device].interfaces.values():
        if i.loopback:
            continue
        addrs = [str(a) for a in i.addresses] or ["-"]
        out.append(f"{i.name:<17}{addrs[0]:<34}{_state(net, device, i):<5}{i.description}")
        out.extend(f"{'':<17}{a}" for a in addrs[1:])
    return "\n".join(out)


# ---- ip -j addr show ------------------------------------------------------

_FOREVER = {"valid_life_time": 4294967295, "preferred_life_time": 4294967295}


def ip_json(net: Network, device: str) -> str:
    """`ip -j addr show`, compact like iproute2 prints it."""
    out: list[dict] = []
    # The kernel numbers lo first.
    ifaces = sorted(net.states[device].interfaces.values(), key=lambda i: not i.loopback)
    for n, i in enumerate(ifaces, start=1):
        m = mac(device, i)
        carrier = i.admin_up and net.linked(device, i.name)
        if i.loopback:
            flags, oper = ["LOOPBACK", "UP", "LOWER_UP"], "UNKNOWN"
        elif not i.admin_up:
            flags, oper = ["BROADCAST", "MULTICAST"], "DOWN"
        elif carrier:
            flags, oper = ["BROADCAST", "MULTICAST", "UP", "LOWER_UP"], "UP"
        else:
            flags, oper = ["NO-CARRIER", "BROADCAST", "MULTICAST", "UP"], "DOWN"
        addrs: list[dict] = []
        for a in i.addresses:
            entry: dict = {"family": "inet", "local": str(a.ip), "prefixlen": a.network.prefixlen}
            if not i.loopback and a.network.prefixlen < 31:
                entry["broadcast"] = str(a.network.broadcast_address)
            entry.update(scope="host" if a.ip.is_loopback else "global", label=i.name, **_FOREVER)
            addrs.append(entry)
        if i.admin_up:
            ll = {"family": "inet6", "local": _link_local(m), "prefixlen": 64, "scope": "link"}
            if not i.loopback and not carrier:
                ll["tentative"] = True
            addrs.append({**ll, **_FOREVER})
        if i.loopback:
            addrs.append({"family": "inet6", "local": "::1", "prefixlen": 128, "scope": "host",
                          "noprefixroute": True, **_FOREVER})
        entry = {
            "ifindex": n, "ifname": i.name, "flags": flags,
            "mtu": 65536 if i.loopback else i.mtu,
            "qdisc": "noqueue" if i.loopback else "fq_codel",
            "operstate": oper, "group": "default", "txqlen": 1000,
            "link_type": "loopback" if i.loopback else "ether",
            "address": m,
            "broadcast": "00:00:00:00:00:00" if i.loopback else "ff:ff:ff:ff:ff:ff",
        }
        if not i.loopback:
            idx = int(i.name[3:])
            entry["altnames"] = [f"enp0s{4 + idx}", f"ens{4 + idx}"]
        entry["addr_info"] = addrs
        out.append(entry)
    out.append({"ifindex": len(out) + 1, "link": None, "ifname": "pim6reg",
                "flags": ["NOARP", "UP", "LOWER_UP"], "mtu": 1452, "qdisc": "noqueue",
                "operstate": "UNKNOWN", "group": "default", "txqlen": 1000,
                "link_type": "pimreg", "addr_info": []})
    return json.dumps(out, separators=(",", ":"))


# ---- show ip route --------------------------------------------------------

ROUTE_HEADER = """Codes: K - kernel route, C - connected, L - local, S - static,
       R - RIP, O - OSPF, I - IS-IS, B - BGP, E - EIGRP, N - NHRP,
       T - Table, v - VNC, V - VNC-Direct, A - Babel, F - PBR,
       f - OpenFabric, t - Table-Direct,
       > - selected route, * - FIB route, q - queued, r - rejected, b - backup
       t - trapped, o - offload failure

IPv4 unicast VRF default:"""

_TAIL = f", weight 1, {UPTIME}"


def _hop_text(h: NextHop) -> str:
    if h.recursive:
        return f"via {h.gateway} (recursive)"
    if h.gateway is None:
        return f"is directly connected, {h.iface}"
    return f"via {h.gateway}, {h.iface}"


def _route_lines(r: Route) -> list[str]:
    sel = ">" if r.selected else " "
    if r.kind in ("C", "L"):
        return [f"{r.kind}{sel}* {r.prefix} is directly connected, {r.nexthops[0].iface}{_TAIL}"]
    if r.kind == "K":
        iface = r.nexthops[0].iface
        return [f"K   {r.prefix} [0/0] is directly connected, {iface} inactive linkdown{_TAIL}"]
    # Static and OSPF routes: "[distance/metric]", then one line per next hop.
    dm = f"[{r.distance}/{r.metric}]"
    if r.blackhole:
        return [f"{r.kind}{sel}* {r.prefix} {dm} unreachable (blackhole){_TAIL}"]
    first = r.nexthops[0]
    fib = "*" if r.selected and not first.recursive else " "
    lead = f"{r.kind}{sel}{fib} {r.prefix} {dm} "
    col = len(lead)
    lines: list[str] = []
    for n, h in enumerate(r.nexthops):
        if n == 0:
            lines.append(lead + _hop_text(h) + _TAIL)
        else:
            flag = "  *" if r.selected and not h.recursive and not h.dup else ""
            lines.append(flag.ljust(col) + _hop_text(h) + _TAIL)
        if h.recursive:
            flag = "  *" if r.selected and not h.dup else ""
            dup = " (dup)" if h.dup else ""
            lines.append(flag.ljust(col + 2) + f"via {h.via}, {h.iface}{dup}{_TAIL}")
    return lines


def show_ip_route(net: Network, device: str, kind: Optional[str] = None) -> str:
    """FRR's `show ip route` (optionally only "C", "S" or "O" routes)."""
    lines = [ROUTE_HEADER]
    for r in net.routes(device):
        if kind is None or r.kind == kind:
            lines.extend(_route_lines(r))
    return "\n".join(lines)


SIMULATION_NOTICE = (
    "Notice:           This device is simulated by OpenNetOps; it is not VyOS.",
    "                  VyOS is a registered trademark of VyOS Networks",
    "                  (vyos.io), made by VyOS Networks and the VyOS community.",
    "                  OpenNetOps is not affiliated with or endorsed by them.",
)


def show_version(hostname: str) -> str:
    return "\n".join(
        [
            f"Version:          VyOS {VERSION}",
            "Release train:    current",
            "Release flavor:   generic",
            "",
            "Built by:         OpenNetOps Simulator",
            "",
            "Architecture:     x86_64",
            "Boot via:         installed image",
            "System type:      Simulated device",
            "",
            "Copyright:        VyOS maintainers and contributors",
            "",
            *SIMULATION_NOTICE,
        ]
    )
