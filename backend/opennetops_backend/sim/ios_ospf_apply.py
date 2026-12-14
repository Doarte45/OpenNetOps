"""What a simulated IOS router's OSPF configuration lines do: `router ospf`
in global configuration, the lines of its mode, and the interfaces' `ip
ospf` lines, with the messages IOS prints (tests/fixtures/ios-ospf-real.json).
"""

from __future__ import annotations

from ipaddress import IPv4Address, IPv4Network
from typing import Optional

from .ios_apply import UNSUPPORTED, Applied
from .ios_cli import Match
from .ios_config import IosConfig
from .ios_ospf import AreaCfg, IosOspf, Network, area_key, attached, note_area
from .ios_ospf_grammar import AREA_DOTTED_HELP, AREA_NUMBER_HELP

REFERENCE_CHANGED = (
    "% OSPF: Reference bandwidth is changed. \n"
    "        Please ensure reference bandwidth is consistent across all routers."
)
RID_RESTART = '% OSPF: Reload or use "clear ip ospf process" command, for this to take effect'
NO_IP = "% OSPF will not operate on this interface until IP is configured on it."
CLASSFUL = "% Only classful networks will be redistributed"


def _err(text: str) -> Applied:
    return Applied(text, error=True)


def _unsupported(line: str) -> Applied:
    return Applied(UNSUPPORTED.format(line.strip()), unsupported=True)


def _area_value(m: Match) -> Optional[str]:
    for n, v in m.path:
        if n.kind and n.word in ("<0-4294967295>", "A.B.C.D") and n.help in (AREA_NUMBER_HELP, AREA_DOTTED_HELP):
            return v
    return None


def _process(cfg: IosConfig, pid: int, line: str) -> Optional[Applied]:
    """Make process `pid` the router's one OSPF process, or say the
    Simulator doesn't model a second."""
    if cfg.ospf is None:
        cfg.ospf = IosOspf(pid)
    elif cfg.ospf.pid != pid:
        return _unsupported(line)
    return None


def router_ospf(cfg: IosConfig, m: Match, line: str, negate: bool) -> Applied:
    """`[no] router ospf PID` in global configuration."""
    pid = int(m.values()[0])
    if negate:
        if cfg.ospf is not None and cfg.ospf.pid == pid:
            cfg.ospf = None
            for i in cfg.interfaces.values():
                if i.ospf.pid == pid:
                    i.ospf.area = i.ospf.pid = None
            tidy(cfg)
        return Applied()
    refused = _process(cfg, pid, line)
    return refused or Applied(mode=("router", str(pid)))


def current_router_id(cfg: IosConfig) -> Optional[IPv4Address]:
    """The ID the running process has: configured, else the highest loopback
    address, else the highest address of an interface that is up."""
    ospf = cfg.ospf
    if ospf is None:
        return None
    if ospf.router_id:
        return ospf.router_id
    loops = [i.primary.ip for i in cfg.interfaces.values() if i.loopback and i.primary and not i.shutdown]
    other = [i.primary.ip for i in cfg.interfaces.values() if not i.loopback and i.primary and not i.shutdown]
    return max(loops or other, default=None)


def apply_router(cfg: IosConfig, m: Match, line: str) -> Applied:
    ospf = cfg.ospf
    assert ospf is not None
    key = m.key
    v = m.values()
    negate = key.startswith("no ")
    words = key[3:] if negate else key
    out = Applied()
    if words.startswith("network "):
        out = _network(cfg, ospf, m, negate)
    elif words.startswith("area "):
        out = _area(cfg, ospf, m, negate)
    elif words.startswith("passive-interface"):
        _passive(ospf, None if words == "passive-interface default" else v[0], negate)
    elif words.startswith("router-id"):
        if negate:
            ospf.router_id = None
        else:
            rid = IPv4Address(v[0])
            if int(rid) == 0:
                return _err("% OSPF: 0.0.0.0 is not a valid router-id")
            before = current_router_id(cfg)
            ospf.router_id = rid
            if before is not None and before != rid and attached(cfg):
                out = Applied(RID_RESTART)
    elif words.startswith("auto-cost"):
        new = 100 if negate else int(v[0]) if v else 100
        changed = new != ospf.reference
        ospf.reference = new
        if changed:
            out = Applied(REFERENCE_CHANGED)
    elif words.startswith("redistribute "):
        proto = m.path[2 if negate else 1][0].word
        if negate:
            ospf.redistribute.pop(proto, None)
        else:
            subnets = m.has("subnets")
            ospf.redistribute[proto] = subnets
            if not subnets:
                out = Applied(CLASSFUL)
    elif words.startswith("default-information originate"):
        if negate:
            ospf.default_originate = None
        else:
            metric = m.value("metric")
            mtype = m.value("metric-type")
            ospf.default_originate = (
                m.has("always"), int(metric) if metric else None, int(mtype) if mtype else None,
            )
    elif key == "exit":
        return Applied(mode=("config",))
    else:
        return _unsupported(line)
    tidy(cfg)
    return out


def _wildcard(addr: str, wild: str) -> tuple[IPv4Address, IPv4Address]:
    """IOS keeps a network statement as address and wildcard: a mask typed
    for the wildcard is inverted, and the address loses its wildcard bits."""
    w = int(IPv4Address(wild))
    inv = ~w & 0xFFFFFFFF
    if w >> 31 and w != 0xFFFFFFFF and not (inv & (inv + 1)):
        w = inv
    return IPv4Address(int(IPv4Address(addr)) & ~w & 0xFFFFFFFF), IPv4Address(w)


def _network(cfg: IosConfig, ospf: IosOspf, m: Match, negate: bool) -> Applied:
    v = m.values()
    addr, wild = _wildcard(v[0], v[1])
    ospf.networks = [n for n in ospf.networks if (n.address, n.wildcard) != (addr, wild)]
    if not negate:
        ospf.networks.append(Network(addr, wild, note_area(cfg, v[2])))
    return Applied()


def _area(cfg: IosConfig, ospf: IosOspf, m: Match, negate: bool) -> Applied:
    typed = _area_value(m)
    assert typed is not None
    dotted = area_key(typed)
    ac = ospf.areas.get(dotted, AreaCfg())
    kind = next((w for w in ("stub", "nssa", "range") if m.has(w)), None)
    if negate:
        if kind is None:
            ospf.areas.pop(dotted, None)
            return Applied()
        if kind in ("stub", "nssa") and ac.kind == kind:
            if m.has("no-summary"):
                ac.no_summary = False
            else:
                ac.kind, ac.no_summary = "normal", False
        elif kind == "range":
            vals = m.values()
            ac.ranges.pop(IPv4Network(f"{vals[1]}/{vals[2]}", strict=False), None)
    elif kind in ("stub", "nssa"):
        if dotted == "0.0.0.0":
            return _err(f"% OSPF: Backbone can not be configured as {'stub' if kind == 'stub' else 'NSSA'} area")
        if ac.kind not in ("normal", kind):
            return _err(f"% OSPF: Area is configured as {'stub area' if ac.kind == 'stub' else 'NSSA'} already")
        ac.kind, ac.no_summary = kind, m.has("no-summary")
    elif kind == "range":
        vals = m.values()
        prefix = IPv4Network(f"{vals[1]}/{vals[2]}", strict=False)
        cost = m.value("cost")
        ac.ranges[prefix] = (not m.has("not-advertise"), int(cost) if cost else None)
    note_area(cfg, typed)
    if ac.empty:
        ospf.areas.pop(dotted, None)
    else:
        ospf.areas[dotted] = ac
    return Applied()


def _passive(ospf: IosOspf, name: Optional[str], negate: bool) -> None:
    if name is None:
        ospf.passive_default = not negate
        ospf.passive.clear()
        ospf.active.clear()
    elif ospf.passive_default:
        (ospf.active.add if negate else ospf.active.discard)(name)
    else:
        (ospf.passive.discard if negate else ospf.passive.add)(name)


def apply_iface_ospf(cfg: IosConfig, name: str, m: Match, line: str) -> Applied:
    """An interface's `[no] ip ospf ...` line."""
    i = cfg.interfaces[name]
    o = i.ospf
    negate = m.key.startswith("no ")
    words = m.key.split()[3 if negate else 2:]
    v = m.values()
    what = words[0]
    if what == "<1-65535>":
        pid = int(v[0])
        if negate:
            if o.pid == pid:
                o.area = o.pid = None
        else:
            refused = _process(cfg, pid, line)
            if refused:
                return refused
            o.pid, o.area = pid, note_area(cfg, v[1])
            tidy(cfg)
            if i.primary is None:
                return Applied(NO_IP)
        tidy(cfg)
        return Applied()
    value = None if negate or len(v) == 0 else int(v[0])
    if what == "cost":
        o.cost = value
    elif what == "dead-interval":
        o.dead = value
    elif what == "hello-interval":
        o.hello = value
    elif what == "priority":
        o.priority = value
    elif what == "mtu-ignore":
        o.mtu_ignore = not negate
    elif what == "network":
        o.network = None if negate else words[1]
    return Applied()


def tidy(cfg: IosConfig) -> None:
    """Forget how an area was typed once nothing refers to it."""
    used: set[str] = set()
    if cfg.ospf is not None:
        used |= {n.area for n in cfg.ospf.networks} | set(cfg.ospf.areas)
    used |= {i.ospf.area for i in cfg.interfaces.values() if i.ospf.area}
    for a in list(cfg.area_forms):
        if a not in used:
            del cfg.area_forms[a]
