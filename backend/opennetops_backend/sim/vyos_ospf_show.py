"""VyOS (FRR 10) OSPF output for a Simulated device: `show ip ospf`,
`show ip ospf interface`, `show ip ospf neighbor` (each also as JSON, the
way `vtysh -c "... json"` prints it) and `show ip ospf route`.

Timers, uptimes and LSA checksums can't mean anything in a simulation;
they get fixed, plausible values."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Optional

from .network import Network
from .ospf import BANDWIDTH_MBIT, OspfIfaceState, OspfNeighbor, OspfRouter
from .ospf_routes import OspfRoute, area_spf

NOT_ENABLED = "% OSPF is not enabled in vrf default"
UPTIME, DEAD = "5m00s", "35.000s"


def _router(net: Network, device: str) -> Optional[OspfRouter]:
    return net.ospf().routers.get(device)


def _checksum(*parts: object) -> int:
    return int(hashlib.sha1(repr(parts).encode()).hexdigest()[:5], 16)


def _area_title(r: OspfRouter, area: str) -> str:
    kind = r.cfg.areas[area].kind
    if area == "0.0.0.0":
        return "0.0.0.0 (Backbone)"
    return f"{area} (Stub)" if kind == "stub" else f"{area} (NSSA)" if kind == "nssa" else area


def _area_stats(net: Network, r: OspfRouter, area: str) -> dict[str, int]:
    """Counts `show ip ospf` reports per area: interfaces, full neighbours,
    and the LSAs this router would hold (router LSAs from the routers it can
    reach in the area, a network LSA per transit network, summaries)."""
    routers = net.ospf().routers
    ifaces = [i for i in r.interfaces.values() if i.cfg.area == area]
    seen, todo = {r.device}, [r.device]
    while todo:
        cur = routers[todo.pop()]
        for i in cur.interfaces.values():
            if i.cfg.area != area:
                continue
            for n in i.neighbors:
                if n.state == "Full" and n.device not in seen:
                    seen.add(n.device)
                    todo.append(n.device)
    transit = {
        (rr.device, i.name)
        for d in seen for rr in [routers[d]] for i in rr.interfaces.values()
        if i.cfg.area == area and i.state == "DR" and any(n.state == "Full" for n in i.neighbors)
    }
    inter = [x for x in net.ospf().routes.get(r.device, []) if x.path == "inter" and x.area == area]
    return {
        "ifaces": len(ifaces),
        "full": sum(1 for i in ifaces for n in i.neighbors if n.state == "Full"),
        "router": len(seen),
        "network": len(transit),
        "summary": len(inter),
        "asbr": sum(1 for d in seen if routers[d].is_asbr and d != r.device),
    }


def _externals(net: Network, r: OspfRouter) -> int:
    return len({x.prefix for x in net.ospf().routes.get(r.device, []) if x.path.startswith("E")}) + (
        1 if r.is_asbr else 0
    )


# ---- show ip ospf ------------------------------------------------------------

HEAD = """ Supports only single TOS (TOS0) routes
 This implementation conforms to RFC2328
 RFC1583Compatibility flag is disabled
 OpaqueCapability flag is disabled
 Initial SPF scheduling delay 200 millisec(s)
 Minimum hold time between consecutive SPFs 1000 millisec(s)
 Maximum hold time between consecutive SPFs 10000 millisec(s)
 Hold time multiplier is currently 1
 SPF algorithm last executed 1m20s ago
 Last SPF duration 259 usecs
 SPF timer is inactive
 LSA minimum interval 5000 msecs
 LSA minimum arrival 1000 msecs
 Write Multiplier set to 20
 Refresh timer 10 secs
 Maximum multiple paths(ECMP) supported 256
 Administrative distance 110"""


def show_ip_ospf(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    lines = [f" OSPF Routing Process, Router ID: {r.router_id}", HEAD]
    if r.is_abr:
        lines.append(" This router is an ABR, ABR type is: Alternative Cisco")
    if r.is_asbr:
        lines.append(" This router is an ASBR (injecting external routing information)")
    ext = _externals(net, r)
    lines += [
        f" Number of external LSA {ext}. Checksum Sum 0x{_checksum('ext', ext):08x}",
        " Number of opaque AS LSA 0. Checksum Sum 0x00000000",
        f" Number of areas attached to this router: {len(r.areas)}",
    ]
    for area in r.areas:
        s = _area_stats(net, r, area)
        lines.append(f" Area ID: {_area_title(r, area)}")
        if area != "0.0.0.0":
            lines.append("   Shortcutting mode: Default, S-bit consensus: no")
        lines += [
            f"   Number of interfaces in this area: Total: {s['ifaces']}, Active: {s['ifaces']}",
            f"   Number of fully adjacent neighbors in this area: {s['full']}",
            "   Area has no authentication",
        ]
        if area != "0.0.0.0":
            lines.append("   Number of full virtual adjacencies going through this area: 0")
        lsas = s["router"] + s["network"] + s["summary"] + s["asbr"]
        lines += ["   SPF algorithm executed 8 times", f"   Number of LSA {lsas}"]
        for label, n in [("router", s["router"]), ("network", s["network"]), ("summary", s["summary"]),
                         ("ASBR summary", s["asbr"]), ("NSSA", 0), ("opaque link", 0), ("opaque area", 0)]:
            lines.append(f"   Number of {label} LSA {n}. Checksum Sum 0x{_checksum(area, label, n) if n else 0:08x}")
        lines.append("")
    return "\n".join(lines) + "\n"


def show_ip_ospf_json(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    ext = _externals(net, r)
    out: dict[str, Any] = {
        "routerId": str(r.router_id), "tosRoutesOnly": True, "rfc2328Conform": True,
        "spfScheduleDelayMsecs": 200, "holdtimeMinMsecs": 1000, "holdtimeMaxMsecs": 10000,
        "holdtimeMultplier": 1, "spfLastExecutedMsecs": 80000, "spfLastDurationMsecs": 0,
        "lsaMinIntervalMsecs": 5000, "lsaMinArrivalMsecs": 1000, "writeMultiplier": 20,
        "refreshTimerMsecs": 10000, "maximumPaths": 256, "preference": 110,
    }
    if r.is_abr:
        out["abrType"] = "Alternative Cisco"
    if r.is_asbr:
        out["asbrRouter"] = "injectingExternalRoutingInformation"
    out.update(lsaExternalCounter=ext, lsaExternalChecksum=_checksum("ext", ext) if ext else 0,
               lsaAsopaqueCounter=0, lsaAsOpaqueChecksum=0, attachedAreaCounter=len(r.areas))
    areas: dict[str, Any] = {}
    for area in r.areas:
        s = _area_stats(net, r, area)
        a: dict[str, Any] = {"backbone": True} if area == "0.0.0.0" else {"shortcuttingMode": "Default"}
        kind = r.cfg.areas[area].kind
        if kind == "stub":
            a["stubNoSummary"] = r.cfg.areas[area].no_summary
            a["stubShortcut"] = False
        elif kind == "nssa":
            a["nssa"] = True
        a.update(areaIfTotalCounter=s["ifaces"], areaIfActiveCounter=s["ifaces"],
                 nbrFullAdjacentCounter=s["full"], authentication="authenticationNone")
        if area != "0.0.0.0":
            a["virtualAdjacenciesPassingCounter"] = 0
        a.update(spfExecutedCounter=8, lsaNumber=s["router"] + s["network"] + s["summary"] + s["asbr"])
        for key, n in [("Router", s["router"]), ("Network", s["network"]), ("Summary", s["summary"]),
                       ("Asbr", s["asbr"]), ("Nssa", 0), ("OpaqueLink", 0), ("OpaqueArea", 0)]:
            a[f"lsa{key}Number"] = n
            a[f"lsa{key}Checksum"] = _checksum(area, key, n) if n else 0
        areas[area] = a
    out["areas"] = areas
    return json.dumps(out, indent=2)


# ---- show ip ospf interface -----------------------------------------------------


def _ifindex(name: str) -> int:
    return 1 if name == "lo" else int(name[3:]) + 2


def _ordered(r: OspfRouter) -> list[OspfIfaceState]:
    return sorted(r.interfaces.values(), key=lambda i: (i.name == "lo", _ifindex(i.name)))


def _iface_text(net: Network, r: OspfRouter, i: OspfIfaceState) -> list[str]:
    loop = i.network_type == "LOOPBACK"
    bw = 0 if loop else BANDWIDTH_MBIT
    mtu = 65536 if loop else i.mtu
    flags = "<UP,LOWER_UP,LOOPBACK,RUNNING>" if loop else "<UP,LOWER_UP,BROADCAST,RUNNING,MULTICAST>"
    bcast = i.address.ip if i.address.network.prefixlen >= 31 or loop else i.address.network.broadcast_address
    out = [
        f"{i.name} is up",
        f"  ifindex {_ifindex(i.name)}, MTU {mtu} bytes, BW {bw} Mbit {flags}",
        f"  Internet Address {i.address.with_prefixlen}, Broadcast {bcast}, Area {i.cfg.area}",
        f"  MTU mismatch detection: {'disabled' if i.cfg.mtu_ignore else 'enabled'}",
        f"  Router ID {r.router_id}, Network Type {i.network_type}, Cost: {i.cost}",
        f"  Transmit Delay is 1 sec, State {i.state}, Priority {i.cfg.priority}",
    ]
    if i.dr:
        out.append(f"  Designated Router (ID) {i.dr[0]} Interface Address {i.dr[1]}/{i.address.network.prefixlen}")
    if i.bdr:
        out.append(f"  Backup Designated Router (ID) {i.bdr[0]}, Interface Address {i.bdr[1]}")
    else:
        out.append("  No backup designated router on this network")
    groups = "<None>" if loop or i.cfg.passive else (
        "OSPFAllRouters OSPFDesignatedRouters" if i.state in ("DR", "Backup") else "OSPFAllRouters"
    )
    out += [
        f"  Multicast group memberships: {groups}",
        f"  Timer intervals configured, Hello {i.cfg.hello}s, Dead {i.cfg.dead}s, Wait {i.cfg.dead}s, Retransmit 5",
    ]
    if i.cfg.passive:
        out.append("    No Hellos (Passive interface)")
    else:
        out.append("    Hello due in inactive" if loop else "    Hello due in 6.557s")
    full = sum(1 for n in i.neighbors if n.state == "Full")
    out += [
        f"  Neighbor Count is {len(i.neighbors)}, Adjacent neighbor count is {full}",
        "  Graceful Restart hello delay: 10s",
        "  LSA retransmissions: 0",
    ]
    return out


def show_ip_ospf_interface(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    return "\n".join(line for i in _ordered(r) for line in _iface_text(net, r, i)) + "\n"


def show_ip_ospf_interface_json(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    out: dict[str, Any] = {}
    for i in _ordered(r):
        loop = i.network_type == "LOOPBACK"
        d: dict[str, Any] = {
            "ifUp": True, "ifIndex": _ifindex(i.name), "mtuBytes": 65536 if loop else i.mtu,
            "bandwidthMbit": 0 if loop else BANDWIDTH_MBIT,
            "ifFlags": "<UP,LOWER_UP,LOOPBACK,RUNNING>" if loop else "<UP,LOWER_UP,BROADCAST,RUNNING,MULTICAST>",
            "ospfEnabled": True, "ipAddress": str(i.address.ip), "ipAddressPrefixlen": i.address.network.prefixlen,
            "ospfIfType": "Broadcast",
            "localIfUsed": str(i.address.ip if loop or i.address.network.prefixlen >= 31 else i.address.network.broadcast_address),
            "area": i.cfg.area, "routerId": str(r.router_id), "networkType": i.network_type,
            "cost": i.cost, "transmitDelaySecs": 1, "state": i.state, "priority": i.cfg.priority,
            "opaqueCapable": True,
        }
        if i.dr:
            d.update(drId=str(i.dr[0]), drAddress=str(i.dr[1]))
        if i.bdr:
            d.update(bdrId=str(i.bdr[0]), bdrAddress=str(i.bdr[1]))
        if not loop and not i.cfg.passive:
            d.update(mcastMemberOspfAllRouters=True)
            if i.state in ("DR", "Backup"):
                d.update(mcastMemberOspfDesignatedRouters=True)
        d.update(timerMsecs=i.cfg.hello * 1000, timerDeadSecs=i.cfg.dead, timerWaitSecs=i.cfg.dead,
                 timerRetransmitSecs=5, timerRetransmitWindowMsecs=50)
        if i.cfg.passive:
            d["timerPassiveIface"] = True
        else:
            d["timerHelloInMsecs"] = 0 if loop else 6557
        d.update(nbrCount=len(i.neighbors), nbrAdjacentCount=sum(1 for n in i.neighbors if n.state == "Full"),
                 grHelloDelaySecs=10, prefixSuppression=False, nbrFilterPrefixList="N/A", lsaRetransmissions=0)
        out[i.name] = d
    return json.dumps({"interfaces": out}, indent=2)


# ---- show ip ospf neighbor ---------------------------------------------------------

NBR_HEADER = (
    "Neighbor ID     Pri State           Up Time         Dead Time Address         "
    "Interface                        RXmtL RqstL DBsmL"
)


def _neighbors(r: OspfRouter) -> list[OspfNeighbor]:
    return sorted(r.neighbors, key=lambda n: (_ifindex(n.iface), int(n.router_id)))


def _state(n: OspfNeighbor) -> str:
    return f"{n.state}/{n.role}"


def show_ip_ospf_neighbor(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    lines = ["", NBR_HEADER]
    for n in _neighbors(r):
        lines.append(
            f"{str(n.router_id):<15} {n.priority:>3} {_state(n):<15} {UPTIME:<15} {DEAD:>9} "
            f"{str(n.address):<15} {n.iface + ':' + str(n.local):<32} {0:>5} {0:>5} {0:>5}"
        )
    return "\n".join(lines) + "\n"


def show_ip_ospf_neighbor_json(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    out: dict[str, list[dict[str, Any]]] = {}
    for n in sorted(_neighbors(r), key=lambda n: int(n.router_id)):
        out.setdefault(str(n.router_id), []).append({
            "nbrState": _state(n), "nbrPriority": n.priority, "converged": n.state,
            "role": "DROther" if n.role == "-" else n.role,
            "upTimeInMsec": 300000, "routerDeadIntervalTimerDueMsec": 35000,
            "upTime": UPTIME, "deadTime": DEAD, "ifaceAddress": str(n.address),
            "ifaceName": f"{n.iface}:{n.local}", "linkStateRetransmissionListCounter": 0,
            "linkStateRequestListCounter": 0, "databaseSummaryListCounter": 0,
        })
    # FRR escapes the slash in "Full/DR".
    return json.dumps({"neighbors": out}, indent=2).replace("/", "\\/")


# ---- show ip ospf route ---------------------------------------------------------


def _via(route: OspfRoute) -> list[str]:
    pad = " " * 27
    hops = sorted(route.hops, key=lambda h: (int(h[1]) if h[1] else -1, h[0]))
    return [f"{pad}directly attached to {iface}" if gw is None else f"{pad}via {gw}, {iface}" for iface, gw in hops]


def show_ip_ospf_route(net: Network, device: str) -> str:
    r = _router(net, device)
    if r is None:
        return NOT_ENABLED
    routes = net.ospf().routes.get(device, [])
    lines = ["============ OSPF network routing table ============"]
    for x in routes:
        if x.path.startswith("E"):
            continue
        if x.discard:
            lines.append(f"{'D IA':<4} {str(x.prefix):<21} Discard entry")
            continue
        code = "N" if x.path == "intra" else "N IA"
        lines.append(f"{code:<4} {str(x.prefix):<21} [{x.cost}] area: {x.area}")
        lines += _via(x)
    lines += ["", "============ OSPF router routing table ============="]
    lines += _router_table(net, r)
    lines += ["", "============ OSPF external routing table ==========="]
    for x in routes:
        if x.path.startswith("E"):
            lines.append(f"{'N ' + x.path:<4} {str(x.prefix):<21} [{x.forward}/{x.cost}] tag: {x.tag}")
            lines += _via(x)
    return "\n".join(lines) + "\n\n"


def _router_table(net: Network, r: OspfRouter) -> list[str]:
    """ABRs and ASBRs this router reaches, from its own areas' shortest paths."""
    view = net.ospf()
    routers = view.routers
    cached_spf = view.spf
    best: dict[str, tuple[int, str, set, bool]] = {}  # device → (cost, area, hops, inter-area)

    def _get_spf(area: str, dev: str):
        hit = cached_spf.get((area, dev))
        return hit if hit is not None else area_spf(routers, area, dev)

    spf = {area: _get_spf(area, r.device) for area in r.areas}
    for area, (dist, first) in spf.items():
        for dev, d in dist.items():
            other = routers[dev]
            if dev != r.device and (other.is_abr or other.is_asbr) and (dev not in best or d < best[dev][0]):
                best[dev] = (d, area, first[dev], False)
    # ASBRs in other areas, through an ABR of ours (non-ABRs only).
    if not r.is_abr:
        abrs = [x for x in routers.values() if x.is_abr]
        for dev, other in routers.items():
            if not other.is_asbr or dev in best or dev == r.device:
                continue
            for area, (dist, first) in spf.items():
                for abr in abrs:
                    if abr.device not in dist:
                        continue
                    for a in abr.areas:
                        d2 = _get_spf(a, abr.device)[0].get(dev)
                        if d2 is not None and (dev not in best or dist[abr.device] + d2 < best[dev][0]):
                            best[dev] = (dist[abr.device] + d2, area, first[abr.device], True)
    out = []
    for dev, (d, area, hops, inter) in sorted(best.items(), key=lambda kv: int(routers[kv[0]].router_id)):
        other = routers[dev]
        # Learned from another area's summary, a router is only an ASBR.
        roles = ", ".join(x for x, on in (("ABR", other.is_abr and not inter), ("ASBR", other.is_asbr)) if on)
        rid = str(other.router_id).ljust(19) + "IA" if inter else str(other.router_id).ljust(21)
        out.append(f"{'R':<4} {rid} [{d}] area: {area}, {roles}")
        out += [f"{' ' * 27}via {gw}, {iface}" for iface, gw in sorted(hops, key=lambda h: (int(h[1] or 0), h[0]))]
    return out
