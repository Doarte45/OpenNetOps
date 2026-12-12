"""What a simulated IOS router's OSPF show commands print: `show ip ospf`
(process, interfaces, neighbours) and `show ip protocols`, laid out as the
lab 7200 prints them (tests/fixtures/ios-ospf-real.json).

Counters the Simulator has no notion of (LSA counts and checksums, SPF
runs, timers, flood scans) are printed as plausible constants."""

from __future__ import annotations

from ipaddress import IPv4Address
from typing import TYPE_CHECKING, Optional

from .ios_cli import Match
from .ios_config import IosConfig, sort_key
from .ios_ospf import area_text, attached, iface_area, is_passive
from .ios_ospf import cost as ospf_cost
from .ios_ospf_apply import current_router_id
from .ios_show import status

if TYPE_CHECKING:
    from .network import Network
    from .ospf import OspfIfaceState, OspfNeighbor, OspfRouter

UPTIME = "00:05:00"
_SHORT = {"FastEthernet": "Fa", "GigabitEthernet": "Gi", "Loopback": "Lo"}

_PROCESS = """\
 Supports only single TOS(TOS0) routes
 Supports opaque LSA
 Supports Link-local Signaling (LLS)
 Supports area transit capability
 Supports NSSA (compatible with RFC 3101)
 Event-log enabled, Maximum number of events: 1000, Mode: cyclic"""

_TIMERS = """\
 Router is not originating router-LSAs with maximum metric
 Initial SPF schedule delay 5000 msecs
 Minimum hold time between two consecutive SPFs 10000 msecs
 Maximum wait time between two consecutive SPFs 10000 msecs
 Incremental-SPF disabled
 Minimum LSA interval 5 secs
 Minimum LSA arrival 1000 msecs
 LSA group pacing timer 240 secs
 Interface flood pacing timer 33 msecs
 Retransmission pacing timer 66 msecs"""

_FLOODING = """\
  Supports Link-local Signaling (LLS)
  Cisco NSF helper support enabled
  IETF NSF helper support enabled"""


def _short(name: str) -> str:
    kind = next((k for k in _SHORT if name.startswith(k)), "")
    return _SHORT.get(kind, "") + name[len(kind):]


class _View:
    """One router's OSPF as IOS shows it: its interfaces in attach order,
    with what the engine made of them."""

    def __init__(self, cfg: IosConfig, net: "Network", device: str) -> None:
        self.cfg = cfg
        self.net = net
        self.device = device
        ospf = cfg.ospf
        assert ospf is not None
        self.ospf = ospf
        self.router: Optional["OspfRouter"] = net.ospf().routers.get(device)
        self.attached = attached(cfg)
        rid = self.router.router_id if self.router else current_router_id(cfg)
        self.router_id = rid or IPv4Address(0)

    def state(self, name: str) -> Optional["OspfIfaceState"]:
        return self.router.interfaces.get(name) if self.router else None

    def area(self, dotted: str) -> str:
        return area_text(self.cfg, dotted)

    def index(self, name: str) -> tuple[int, int]:
        """IOS's `Index i/j`: the interface's place in its area and overall."""
        names = [n for n, _ in self.attached]
        area = dict(self.attached)[name]
        in_area = [n for n, a in self.attached if a == area]
        return in_area.index(name) + 1, names.index(name) + 1

    def ordered(self) -> list[tuple[str, str]]:
        """Display order: by area; loopbacks first, the others newest first."""
        out = []
        for area in sorted({a for _, a in self.attached}, key=lambda a: int(IPv4Address(a))):
            here = [n for n, a in self.attached if a == area]
            loops = [n for n in here if n.startswith("Loopback")]
            out += [(n, area) for n in loops + [n for n in reversed(here) if n not in loops]]
        return out

    def areas(self) -> list[str]:
        used = {a for _, a in self.attached} | set(self.ospf.areas)
        return sorted(used, key=lambda a: int(IPv4Address(a)))

    def neighbors(self) -> list["OspfNeighbor"]:
        out = []
        for name, _ in self.ordered():
            st = self.state(name)
            if st:
                out += sorted(st.neighbors, key=lambda n: int(n.router_id))
        return out

    def is_asbr(self) -> bool:
        nssa = any(a.kind == "nssa" for a in self.ospf.areas.values())
        return bool(self.ospf.redistribute or self.ospf.default_originate) or (nssa and self.is_abr())

    def is_abr(self) -> bool:
        areas = {a for _, a in self.attached}
        return len(areas) > 1 and "0.0.0.0" in areas


# ---- show ip ospf ---------------------------------------------------------------


def _role_line(v: _View) -> list[str]:
    abr, asbr = v.is_abr(), v.is_asbr()
    if abr and asbr:
        out = [" It is an area border and autonomous system boundary router"]
    elif abr:
        return [" It is an area border router"]
    elif asbr:
        out = [" It is an autonomous system boundary router"]
    else:
        return []
    out.append(" Redistributing External Routes from,")
    for proto in ("connected", "static"):
        if proto in v.ospf.redistribute:
            subnets = ", includes subnets in redistribution" if v.ospf.redistribute[proto] else ""
            out.append(f"    {proto}{subnets}")
    return out


def _area_counts(v: _View) -> str:
    kinds = [v.ospf.areas[a].kind if a in v.ospf.areas else "normal" for a in v.areas()]
    return (
        f"Number of areas in this router is {len(kinds)}. {kinds.count('normal')} normal "
        f"{kinds.count('stub')} stub {kinds.count('nssa')} nssa"
    )


def _range_lines(v: _View, dotted: str) -> list[str]:
    ac = v.ospf.areas.get(dotted)
    if ac is None:
        return []
    out = []
    for prefix, (advertise, cost) in sorted(ac.ranges.items(), key=lambda r: (int(r[0].network_address), r[0].prefixlen)):
        parts = [st for n, a in v.attached if a == dotted and (st := v.state(n))]
        inside = [p for p in parts if p.address.network.subnet_of(prefix)]
        metric = cost if cost is not None else max((p.cost for p in inside), default=0)
        active = f"Active({metric})" if inside else "Passive"
        out.append(f"\t   {prefix} {active} {'Advertise' if advertise else 'DoNotAdvertise'} ")
    return out


def _area_block(v: _View, dotted: str) -> list[str]:
    name = f"BACKBONE({v.area(dotted)})" if dotted == "0.0.0.0" else v.area(dotted)
    here = [n for n, a in v.attached if a == dotted]
    loops = sum(1 for n in here if (st := v.state(n)) and st.network_type == "LOOPBACK")
    count = f"Number of interfaces in this area is {len(here)}" + (f" ({loops} loopback)" if loops else "")
    out = [f"    Area {name}", f"        {count}"]
    ac = v.ospf.areas.get(dotted)
    if ac and ac.kind == "stub":
        out.append("        It is a stub area" + (", no summary LSA in this area" if ac.no_summary else ""))
        if v.is_abr():
            out.append("        Generates stub default route with cost 1")
    elif ac and ac.kind == "nssa":
        out += ["        It is a NSSA area", "        Perform type-7/type-5 LSA translation"]
    out += [
        "\tArea has no authentication",
        "\tSPF algorithm last executed 00:00:45.000 ago",
        "\tSPF algorithm executed 4 times",
        "\tArea ranges are",
        *_range_lines(v, dotted),
        "\tNumber of LSA 1. Checksum Sum 0x000000",
        "\tNumber of opaque link LSA 0. Checksum Sum 0x000000",
        "\tNumber of DCbitless LSA 0",
        "\tNumber of indication LSA 0",
        "\tNumber of DoNotAge LSA 0",
        "\tFlood list length 0",
    ]
    return out


def ip_ospf(v: _View) -> str:
    out = [
        f' Routing Process "ospf {v.ospf.pid}" with ID {v.router_id}',
        " Start time: 00:00:46.000, Time elapsed: 01:00:00.000",
        _PROCESS,
        *_role_line(v),
        _TIMERS,
        " Number of external LSA 0. Checksum Sum 0x000000",
        " Number of opaque AS LSA 0. Checksum Sum 0x000000",
        " Number of DCbitless external and opaque AS LSA 0",
        " Number of DoNotAge external and opaque AS LSA 0",
        f" {_area_counts(v)}",
        " Number of areas transit capable is 0",
        " External flood list length 0",
        " IETF NSF helper support enabled",
        " Cisco NSF helper support enabled",
        f" Reference bandwidth unit is {v.ospf.reference} mbps",
    ]
    for a in v.areas():
        out += _area_block(v, a)
    return "\n".join(out) + "\n"


# ---- show ip ospf interface ---------------------------------------------------------

_BRIEF_STATE = {"LOOPBACK": "LOOP", "POINTOPOINT": "P2P"}
_ROLE = {"DR": "DR", "Backup": "BDR", "DROther": "DROTHER"}


def _iface_state(st: Optional["OspfIfaceState"]) -> str:
    if st is None:
        return "DOWN"
    if st.network_type == "LOOPBACK":
        return "LOOPBACK"
    if st.network_type == "POINTOPOINT":
        return "POINT_TO_POINT"
    return _ROLE.get(st.state, "DROTHER")


def interface_brief(v: _View) -> str:
    out = ["Interface    PID   Area            IP Address/Mask    Cost  State Nbrs F/C"]
    for name, area in v.ordered():
        i = v.cfg.interfaces[name]
        st = v.state(name)
        state = _iface_state(st)
        state = _BRIEF_STATE.get(st.network_type, state.replace("DROTHER", "DROTH")) if st else state
        nbrs = st.neighbors if st else []
        full = sum(1 for n in nbrs if n.state == "Full")
        addr = f"{i.primary.ip}/{i.primary.network.prefixlen}" if i.primary else ""
        cost = st.cost if st else ospf_cost(v.ospf, i)
        out.append(f"{_short(name):<13}{v.ospf.pid:<6}{v.area(area):<16}{addr:<19}{cost:<6}{state:<6}{full}/{len(nbrs)}")
    return "\n".join(out)


def _network_type(st: Optional["OspfIfaceState"], v: _View, name: str) -> str:
    if st is not None:
        return {"POINTOPOINT": "POINT_TO_POINT"}.get(st.network_type, st.network_type)
    if name.startswith("Loopback") and v.cfg.interfaces[name].ospf.network != "point-to-point":
        return "LOOPBACK"
    return "POINT_TO_POINT" if v.cfg.interfaces[name].ospf.network == "point-to-point" else "BROADCAST"


def _iface_detail(v: _View, name: str, area: str) -> list[str]:
    i = v.cfg.interfaces[name]
    st = v.state(name)
    line, proto = status(v.net, v.device, name)
    how = iface_area(v.ospf, i)[1]
    how = "Interface Enable" if how == "Interface Attached" else how
    cost = st.cost if st else ospf_cost(v.ospf, i)
    ntype = _network_type(st, v, name)
    assert i.primary is not None
    out = [
        f"{name} is {line}, line protocol is {proto} ",
        f"  Internet Address {i.primary.ip}/{i.primary.network.prefixlen}, Area {v.area(area)}, Attached via {how}",
        f"  Process ID {v.ospf.pid}, Router ID {v.router_id}, Network Type {ntype}, Cost: {cost}",
        "  Topology-MTID    Cost    Disabled    Shutdown      Topology Name",
        f"        0           {cost:<10}no          no            Base",
    ]
    if how == "Interface Enable":
        out.append("  Enabled by interface config, including secondary ip addresses")
    if ntype == "LOOPBACK":
        return out + ["  Loopback interface is treated as a stub Host"]
    hello = i.ospf.hello or 10
    dead = i.ospf.dead or hello * 4
    state = _iface_state(st)
    if ntype == "POINT_TO_POINT":
        out.append(f"  Transmit Delay is 1 sec, State {state}")
    else:
        prio = 1 if i.ospf.priority is None else i.ospf.priority
        out.append(f"  Transmit Delay is 1 sec, State {state}, Priority {prio}")
        dr = st.dr if st else None
        bdr = st.bdr if st else None
        out.append(f"  Designated Router (ID) {dr[0]}, Interface address {dr[1]}" if dr else "  No designated router on this network")
        out.append(
            f"  Backup Designated router (ID) {bdr[0]}, Interface address {bdr[1]}" if bdr
            else "  No backup designated router on this network"
        )
    out += [f"  Timer intervals configured, Hello {hello}, Dead {dead}, Wait {dead}, Retransmit 5", "    oob-resync timeout 40"]
    if st is None:
        return out
    if is_passive(v.ospf, name):
        out.append("    No Hellos (Passive interface)")
    elif not name.startswith("Loopback"):
        out.append(f"    Hello due in 00:00:{hello // 2:02d}")
    a, b = v.index(name)
    nbrs = sorted(st.neighbors, key=lambda n: int(n.router_id))
    full = [n for n in nbrs if n.state == "Full"]
    out += [
        _FLOODING,
        f"  Index {a}/{b}, flood queue length 0",
        "  Next 0x0(0)/0x0(0)",
        "  Last flood scan length is 1, maximum is 1",
        "  Last flood scan time is 0 msec, maximum is 0 msec",
        f"  Neighbor Count is {len(nbrs)}, Adjacent neighbor count is {len(full)} ",
    ]
    for n in full:
        tag = {"DR": "  (Designated Router)", "Backup": "  (Backup Designated Router)"}.get(n.role, "")
        out.append(f"    Adjacent with neighbor {n.router_id}{tag}")
    out.append("  Suppress hello for 0 neighbor(s)")
    return out


def interface(v: _View, only: Optional[str]) -> str:
    rows = v.ordered()
    if only is not None:
        rows = [(n, a) for n, a in rows if n == only]
        if not rows:
            return f"%OSPF: OSPF not enabled on {only}"
    out: list[str] = []
    for name, area in rows:
        out += _iface_detail(v, name, area)
    return "\n".join(out)


# ---- show ip ospf neighbor ------------------------------------------------------------


def _nbr_state(n: "OspfNeighbor") -> tuple[str, str]:
    state = {"Full": "FULL", "2-Way": "2WAY", "ExStart": "EXSTART", "Exchange": "EXCHANGE"}[n.state]
    role = "  -" if n.role == "-" else {"DR": "DR", "Backup": "BDR"}.get(n.role, "DROTHER")
    return state, role


def _dead(n: "OspfNeighbor") -> str:
    left = max(n.dead - 2, 0)
    return f"{left // 3600:02d}:{left // 60 % 60:02d}:{left % 60:02d}"


def neighbor(v: _View, nbrs: list["OspfNeighbor"]) -> str:
    out = ["", "Neighbor ID     Pri   State           Dead Time   Address         Interface"]
    for n in nbrs:
        state, role = _nbr_state(n)
        pri = 0 if n.role == "-" else n.priority
        out.append(f"{str(n.router_id):<15}{pri:>4}   {state + '/' + role:<16}{_dead(n):<12}{str(n.address):<16}{n.iface}")
    return "\n".join(out)


def _options(v: _View, n: "OspfNeighbor") -> tuple[str, str, bool]:
    """The option bits the neighbour's Hellos and database descriptions
    carry, and whether it signals link-locally (another IOS router)."""
    kind = v.ospf.areas[a].kind if (a := dict(v.attached).get(n.iface)) in v.ospf.areas else "normal"
    peer = v.net.states.get(n.device)
    lls = bool(peer and peer.ospf and peer.ospf.lls)
    bits = [b for b, on in (("N-bit", kind == "nssa"), ("E-bit", kind == "normal")) if on]
    value = (0x08 if kind == "nssa" else 0x02 if kind == "normal" else 0) | (0x10 if lls else 0)
    hello = bits + (["L-bit"] if lls else [])
    dbd = hello + (["O-bit"] if lls else [])
    dbd_value = value | (0x40 if lls else 0)
    return f"0x{value:X} in Hello ({', '.join(hello)})", f"0x{dbd_value:X} in DBD ({', '.join(dbd)})", lls


def neighbor_detail(v: _View, nbrs: list["OspfNeighbor"]) -> str:
    out = []
    for n in nbrs:
        state, _ = _nbr_state(n)
        st = v.state(n.iface)
        area = dict(v.attached).get(n.iface, "0.0.0.0")
        dr = st.dr[1] if st and st.dr and n.role != "-" else IPv4Address(0)
        bdr = st.bdr[1] if st and st.bdr and n.role != "-" else IPv4Address(0)
        hello, dbd, lls = _options(v, n)
        out += [
            f" Neighbor {n.router_id}, interface address {n.address}",
            f"    In the area {v.area(area)} via interface {n.iface}",
            f"    Neighbor priority is {0 if n.role == '-' else n.priority}, State is {state}, "
            f"{6 if state == 'FULL' else 2} state changes",
            f"    DR is {dr} BDR is {bdr}",
            f"    Options is {hello}",
            *([f"    Options is {dbd}"] if state == "FULL" else []),
            *(["    LLS Options is 0x1 (LR)"] if lls else []),
            f"    Dead timer due in {_dead(n)}",
            f"    Neighbor is up for {UPTIME}",
            "    Index 0/0, retransmission queue length 0, number of retransmission 0",
            "    First 0x0(0)/0x0(0) Next 0x0(0)/0x0(0)",
            "    Last retransmission scan length is 0, maximum is 0",
            "    Last retransmission scan time is 0 msec, maximum is 0 msec",
        ]
    return "\n".join(out)


# ---- show ip protocols -----------------------------------------------------------------


def protocols(v: _View) -> str:
    out = [
        "*** IP Routing is NSF aware ***",
        "",
        f'Routing Protocol is "ospf {v.ospf.pid}"',
        "  Outgoing update filter list for all interfaces is not set",
        "  Incoming update filter list for all interfaces is not set",
        f"  Router ID {v.router_id}",
        *[ln.replace(" It is", "  It is", 1) if ln.startswith(" It is") else ln for ln in _role_line(v)],
        f"  {_area_counts(v)}",
        "  Maximum path: 4",
        "  Routing for Networks:",
    ]
    for n in sorted(v.ospf.networks, key=lambda n: (int(n.address), int(n.wildcard))):
        out.append(f"    {n.address} {n.wildcard} area {v.area(n.area)}")
    explicit: dict[str, list[str]] = {}
    for name, area in v.ordered():
        if iface_area(v.ospf, v.cfg.interfaces[name])[1] == "Interface Attached":
            explicit.setdefault(area, []).append(name)
    for area, names in explicit.items():
        out.append(f"  Routing on Interfaces Configured Explicitly (Area {v.area(area)}):")
        out += [f"    {n}" for n in names]
    passive = [n for n in v.cfg.interfaces if is_passive(v.ospf, n)]
    if passive:
        out.append("  Passive Interface(s):")
        out += [f"    {n}" for n in sorted(passive, key=lambda n: (n.startswith("Loopback"), sort_key(n)))]
    sources = _sources(v)
    out += ["  Routing Information Sources:", "    Gateway         Distance      Last Update"]
    out += [f"    {str(rid):<15}{110:>9}      {UPTIME}" for rid in sources]
    out += ["  Distance: (default is 110)", ""]
    return "\n".join(out)


def _sources(v: _View) -> list[IPv4Address]:
    """The routers whose LSAs this one routes with: the others in its areas."""
    if v.router is None:
        return []
    routers = v.net.ospf().routers
    spf = v.net.ospf().spf
    seen: set[IPv4Address] = set()
    for area in v.router.areas:
        dist = spf.get((area, v.device), ({}, {}))[0]
        seen |= {routers[d].router_id for d in dist if d != v.device and d in routers}
    return sorted(seen, key=int)


# ---- dispatch -----------------------------------------------------------------------------


def show(cfg: IosConfig, net: "Network", device: str, m: Match) -> Optional[str]:
    """The answer to a `show ip ospf ...` or `show ip protocols` line, or
    None if `m` isn't one."""
    key = m.key
    if not key.startswith(("show ip ospf", "show ip protocols")):
        return None
    if cfg.ospf is None:
        return ""
    v = _View(cfg, net, device)
    if key == "show ip protocols":
        return protocols(v)
    words = key.split()[3:]
    if not words:
        return ip_ospf(v)
    if words[0] == "<1-65535>":
        return ip_ospf(v) if int(m.values()[0]) == cfg.ospf.pid else ""
    iface = next((val for n, val in m.path if n.kind.startswith("iface")), None)
    if words[0] == "interface":
        return interface_brief(v) if words[1:] == ["brief"] else interface(v, iface)
    if words[0] == "neighbor":
        nbrs = v.neighbors()
        if iface is not None:
            if iface not in dict(v.attached):
                return f"%OSPF: OSPF not enabled on {iface}"
            nbrs = [n for n in nbrs if n.iface == iface]
        addr = next((val for n, val in m.path if n.kind == "ip"), None)
        if addr is not None:
            nbrs = [n for n in nbrs if str(n.router_id) == addr]
        return neighbor_detail(v, nbrs) if m.has("detail") else neighbor(v, nbrs)
    return None
