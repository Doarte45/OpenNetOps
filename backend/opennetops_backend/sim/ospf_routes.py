"""OSPF in the Simulator, part two: the routes. Shortest paths per area over
the adjacencies ospf.py found, inter-area routes through ABRs (with area
ranges, stub and NSSA areas), and external routes from ASBRs.

There is no link-state database: the routes are computed straight from
what each router would advertise, which gives the same result."""

from __future__ import annotations

import heapq
from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Network
from typing import TYPE_CHECKING, Optional

from .ospf import OspfRouter

if TYPE_CHECKING:
    from .network import Network

BACKBONE = "0.0.0.0"
DEFAULT = IPv4Network("0.0.0.0/0")
EXTERNAL_METRIC = 20  # redistribute's default metric (type 2)
STUB_DEFAULT_COST = 1  # an ABR's default route into a stub area

Hop = tuple[str, Optional[IPv4Address]]  # (egress interface, next-hop address or None if on-link)


@dataclass
class OspfRoute:
    prefix: IPv4Network
    path: str  # "intra", "inter", "E1", "E2" (N1/N2 inside an NSSA)
    cost: int  # metric shown: the path cost, or the external metric for type 2
    area: str
    hops: set[Hop] = field(default_factory=set)
    discard: bool = False  # an ABR's blackhole for an area range
    forward: int = 0  # cost to the ASBR, for comparing type 2 externals
    tag: int = 0  # an external's route tag
    # Who advertised the route each next hop leads to (router ID).
    origins: dict[Hop, IPv4Address] = field(default_factory=dict)


def _edges(routers: dict[str, OspfRouter], area: str) -> dict[str, list[tuple[str, str, IPv4Address, int]]]:
    """Per router in the area: (neighbour device, our interface, their address, cost)."""
    out: dict[str, list[tuple[str, str, IPv4Address, int]]] = {}
    for r in routers.values():
        for i in r.interfaces.values():
            if i.cfg.area != area:
                continue
            for n in i.neighbors:
                if not n.usable:
                    continue
                # Across a transit network, two DROthers (2-Way with each
                # other) still reach each other if both are Full with the DR.
                if n.state == "2-Way" and i.network_type == "BROADCAST":
                    if not _both_full_with_dr(routers, i, n):
                        continue
                elif n.state != "Full":
                    continue
                out.setdefault(r.device, []).append((n.device, i.name, n.address, i.cost))
    return out


def _both_full_with_dr(routers: dict[str, OspfRouter], i, n) -> bool:
    """Two DROthers (2-Way with each other) still reach each other through the
    transit network if both are Full with the DR."""
    if not i.dr:
        return False
    mine = any(x.state == "Full" and x.router_id == i.dr[0] for x in i.neighbors)
    theirs_iface = routers[n.device].interfaces.get(_iface_on(routers[n.device], n.address))
    theirs = theirs_iface is not None and any(
        x.state == "Full" and x.router_id == i.dr[0] for x in theirs_iface.neighbors
    )
    return mine and theirs


def _iface_on(r: OspfRouter, addr: IPv4Address) -> str:
    return next((name for name, i in r.interfaces.items() if i.address.ip == addr), "")


def area_spf(routers: dict[str, OspfRouter], area: str, device: str) -> tuple[dict[str, int], dict[str, set[Hop]]]:
    """Shortest paths from a router within one area."""
    return _spf(_edges(routers, area), device)


def _spf(edges, source: str) -> tuple[dict[str, int], dict[str, set[Hop]]]:
    """Dijkstra with equal-cost first hops."""
    dist = {source: 0}
    first: dict[str, set[Hop]] = {source: set()}
    queue = [(0, source)]
    done: set[str] = set()
    while queue:
        d, u = heapq.heappop(queue)
        if u in done:
            continue
        done.add(u)
        for v, iface, addr, cost in edges.get(u, []):
            nd = d + cost
            hops = {(iface, addr)} if u == source else first[u]
            if v not in dist or nd < dist[v]:
                dist[v], first[v] = nd, set(hops)
                heapq.heappush(queue, (nd, v))
            elif nd == dist[v]:
                first[v] |= hops
    return dist, first


def _advertised(r: OspfRouter, area: str) -> list[tuple[IPv4Network, int, str]]:
    """The networks a router puts in an area: (prefix, cost, interface)."""
    out = []
    for i in r.interfaces.values():
        if i.cfg.area != area:
            continue
        prefix = IPv4Network(f"{i.address.ip}/32") if i.network_type == "LOOPBACK" else i.address.network
        out.append((prefix, i.cost, i.name))
    return out


def _better(new: OspfRoute, old: Optional[OspfRoute]) -> bool:
    order = {"intra": 0, "inter": 1, "E1": 2, "E2": 3}
    if old is None:
        return True
    if order[new.path] != order[old.path]:
        return order[new.path] < order[old.path]
    return (new.cost, new.forward) < (old.cost, old.forward)


def _offer(table: dict[IPv4Network, OspfRoute], route: OspfRoute) -> None:
    old = table.get(route.prefix)
    if _better(route, old):
        table[route.prefix] = route
    elif old and (route.path, route.cost, route.forward) == (old.path, old.cost, old.forward):
        old.hops |= route.hops
        for hop, rid in route.origins.items():
            old.origins.setdefault(hop, rid)
        # Equal routes from two areas: FRR reports the non-backbone one.
        old.area = max(old.area, route.area, key=lambda a: int(IPv4Address(a)))


def compute(net: "Network", routers: dict[str, OspfRouter]) -> dict[str, list[OspfRoute]]:
    return compute_with_spf(net, routers)[0]


def compute_with_spf(
    net: "Network", routers: dict[str, OspfRouter]
) -> tuple[dict[str, list[OspfRoute]], dict[tuple[str, str], tuple[dict[str, int], dict[str, set[Hop]]]]]:
    areas = sorted({a for r in routers.values() for a in r.areas}, key=lambda a: int(IPv4Address(a)))
    edges = {a: _edges(routers, a) for a in areas}
    spf = {(a, d): _spf(edges[a], d) for a in areas for d, r in routers.items() if a in r.area_set}
    tables: dict[str, dict[IPv4Network, OspfRoute]] = {d: {} for d in routers}

    # 1. Intra-area routes.
    intra: dict[tuple[str, str], dict[IPv4Network, OspfRoute]] = {}
    for (area, dev), (dist, first) in spf.items():
        own: dict[IPv4Network, OspfRoute] = {}
        for other, d in dist.items():
            for prefix, cost, iface in _advertised(routers[other], area):
                hops = {(iface, None)} if other == dev else first[other]
                origin = routers[other].router_id
                _offer(own, OspfRoute(prefix, "intra", d + cost, area, set(hops), origins=dict.fromkeys(hops, origin)))
        intra[(area, dev)] = own
        for route in own.values():
            _offer(tables[dev], OspfRoute(route.prefix, "intra", route.cost, area, set(route.hops), origins=dict(route.origins)))

    abrs = [r for r in routers.values() if r.is_abr]

    def summaries_from(abr: OspfRouter, into: str) -> dict[IPv4Network, int]:
        """What an ABR advertises into an area: its routes of other areas
        (ranges applied), each with its cost from the ABR."""
        out: dict[IPv4Network, int] = {}
        for area in abr.areas:
            if area == into:
                continue
            routes = intra[(area, abr.device)]
            ranges = abr.cfg.areas[area].ranges
            range_max: dict[IPv4Network, int] = {}
            if ranges:
                # Precompute max cost per range over all prefixes inside it (handles nested ranges).
                for g in ranges:
                    if g.advertise and g.cost is None:
                        m = max((r.cost for p, r in routes.items() if p.subnet_of(g.prefix)), default=0)
                        range_max[g.prefix] = m
            for prefix, route in routes.items():
                rng = next((g for g in ranges if prefix.subnet_of(g.prefix)), None)
                if rng is None:
                    out[prefix] = min(out.get(prefix, route.cost), route.cost)
                elif rng.advertise:
                    out[rng.prefix] = rng.cost if rng.cost is not None else range_max[rng.prefix]
        if into != BACKBONE:
            # Into a non-backbone area: what the backbone knows, too.
            for prefix, route in tables[abr.device].items():
                if route.path == "inter" and route.area == BACKBONE and prefix not in out:
                    out[prefix] = route.cost
        return out

    def inter_for(area: str, devices: list[str]) -> None:
        for abr in abrs:
            if area not in abr.area_set:
                continue
            kind = abr.cfg.areas[area]
            sums = {} if kind.no_summary and kind.kind != "normal" else summaries_from(abr, area)
            if kind.kind == "stub" or (kind.kind == "nssa" and kind.no_summary):
                sums[DEFAULT] = STUB_DEFAULT_COST
            for dev in devices:
                if dev == abr.device or area not in routers[dev].area_set:
                    continue
                dist, first = spf[(area, dev)]
                if abr.device not in dist:
                    continue
                for prefix, cost in sums.items():
                    if prefix in intra[(area, dev)]:
                        continue
                    hops = set(first[abr.device])
                    origins = dict.fromkeys(hops, abr.router_id)
                    _offer(tables[dev], OspfRoute(prefix, "inter", dist[abr.device] + cost, area, hops, origins=origins))

    # 2. The backbone (ABRs included) learns the other areas; then each
    # other area learns the rest from its ABRs.
    inter_for(BACKBONE, list(routers))
    non_abrs = [d for d, r in routers.items() if not r.is_abr]
    for area in areas:
        if area != BACKBONE:
            inter_for(area, non_abrs)

    # 3. Discard routes for area ranges on ABRs.
    for abr in abrs:
        for area in abr.areas:
            for rng in abr.cfg.areas[area].ranges:
                if rng.advertise and any(p.subnet_of(rng.prefix) for p in intra[(area, abr.device)]):
                    _offer(tables[abr.device], OspfRoute(rng.prefix, "inter", 0, area, discard=True))

    _externals(net, routers, abrs, spf, tables)
    return (
        {d: sorted(t.values(), key=lambda x: (int(x.prefix.network_address), x.prefix.prefixlen)) for d, t in tables.items()},
        spf,
    )


def _external_prefixes(net: "Network", r: OspfRouter) -> list[tuple[IPv4Network, int, int]]:
    """What an ASBR redistributes: (prefix, metric, metric type)."""
    st = net.states[r.device]
    out: list[tuple[IPv4Network, int, int]] = []
    if "static" in r.cfg.redistribute:
        for sr in st.static_routes:
            if sr.blackhole or (sr.iface and sr.iface in st.interfaces) or (
                sr.next_hop and any(sr.next_hop in a.network for i in st.interfaces.values() for a in i.addresses)
            ):
                if "static" not in r.cfg.classful_only or _classful(sr.prefix):
                    out.append((sr.prefix, EXTERNAL_METRIC, 2))
    if "connected" in r.cfg.redistribute:
        for i in st.interfaces.values():
            if i.name not in r.cfg.interfaces and net.oper_up(r.device, i):
                out += [
                    (a.network, EXTERNAL_METRIC, 2)
                    for a in i.addresses
                    if not a.ip.is_loopback and ("connected" not in r.cfg.classful_only or _classful(a.network))
                ]
    if r.cfg.default_originate:
        always, metric, mtype = r.cfg.default_originate
        has_default = any(sr.prefix == DEFAULT for sr in st.static_routes)
        if always or has_default:
            out.append((DEFAULT, metric, mtype))
    return out


def _classful(prefix: IPv4Network) -> bool:
    """Whether a prefix is a whole class A, B or C network."""
    first = int(prefix.network_address) >> 24
    if first >= 224:
        return False  # class D and E have no classful network
    return prefix.prefixlen == (8 if first < 128 else 16 if first < 192 else 24)


def _externals(net, routers, abrs, spf, tables) -> None:
    for asbr in routers.values():
        if not asbr.is_asbr:
            continue
        prefixes = _external_prefixes(net, asbr)
        # An ASBR only in stub areas can't originate type 5s at all.
        kinds = {a: asbr.cfg.areas[a].kind for a in asbr.areas}
        if kinds and all(k == "stub" for k in kinds.values()):
            continue
        for dev, r in routers.items():
            if dev == asbr.device:
                continue
            best: Optional[tuple[int, str, set[Hop]]] = None
            for area in r.areas:
                kind = r.cfg.areas[area].kind
                if kind == "stub":
                    continue
                if kind == "nssa" and kinds.get(area) != "nssa":
                    continue  # type 5s don't enter an NSSA
                reach = _reach(abrs, spf, area, dev, asbr.device)
                if reach and (best is None or reach[0] < best[0]):
                    best = (reach[0], area, reach[1])
            if best is None:
                continue
            for prefix, metric, mtype in prefixes:
                cost = metric if mtype == 2 else metric + best[0]
                origins = dict.fromkeys(best[2], asbr.router_id)
                tag = asbr.cfg.default_tag if prefix == DEFAULT else 0
                route = OspfRoute(prefix, f"E{mtype}", cost, best[1], set(best[2]), forward=best[0], origins=origins, tag=tag)
                _offer(tables[dev], route)


def _reach(abrs, spf, area, dev, asbr) -> Optional[tuple[int, set[Hop]]]:
    """Cost and first hops from a router to an ASBR: in the same area, or
    through an ABR of this area that reaches it."""
    dist, first = spf[(area, dev)]
    if asbr in dist:
        return dist[asbr], set(first[asbr])
    best = None
    for abr in abrs:
        if abr.device not in dist or abr.device == dev:
            continue
        for a in abr.areas:
            d2 = spf.get((a, abr.device), ({}, {}))[0]
            if asbr in d2:
                total = dist[abr.device] + d2[asbr]
                if best is None or total < best[0]:
                    best = (total, set(first[abr.device]))
    return best
