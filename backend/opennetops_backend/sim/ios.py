"""The Cisco IOS front end of the Simulator: a Cisco 7200 running IOS
15.2(4)S6, as the lab template runs it. Its command line has IOS's modes
(user and privileged EXEC, global, interface and line configuration), takes
any unambiguous abbreviation, and applies each configuration line at once;
there is no commit.

A Terminal session's mode travels in `state`; a `config` Batch runs as if
typed after `configure terminal`, and a `show` Batch in privileged EXEC.
"""

from __future__ import annotations

import ipaddress
from dataclasses import dataclass, replace
from ipaddress import IPv4Address
from typing import TYPE_CHECKING, Any, Optional

from . import ios_ospf_show, ios_probes, ios_show
from .ios_apply import UNSUPPORTED, Applied, apply_config, apply_iface, apply_line
from .ios_cli import (
    Ctx,
    Error,
    Match,
    Node,
    canonical_iface,
    help_text,
    is_ip,
    kw,
    match,
    run_pipe,
    tokens,
)
from .ios_config import PORTS as PORTS  # the 7200's ports, for Link warnings
from .ios_config import IosConfig, IosIface, LineCfg
from .ios_grammar import CONFIG, EXEC, INTERFACE, LINE, ROUTER, USER_EXEC
from .ios_ospf import to_model
from .ios_ospf_apply import apply_iface_ospf, apply_router, router_ospf
from .ios_render import stored
from .model import DeviceState, Iface, StaticRoute

if TYPE_CHECKING:
    from . import World

REJECTED = "% [simulated] batch rejected; the configuration was not changed"
NEEDS_CONFIG = "% [simulated] configuration commands need a config batch"
CONFIG_HINT = "Enter configuration commands, one per line.  End with CNTL/Z."
INVALID = "% Invalid input detected at '^' marker."

# `do` runs an EXEC command from any configuration mode; only global
# configuration lists it (as `do-exec`).
_DO = kw(
    "do-exec", "Run an EXEC command without leaving configuration",
    *(c for c in EXEC.children if c.word not in ("configure", "disable", "enable")),
    others=EXEC.others, closed=True,
)
_DO_TREE = Node("", children=(_DO,))
TREES = {
    "user": USER_EXEC,
    "exec": EXEC,
    "config": replace(CONFIG, children=CONFIG.children + (_DO,)),
    "if": INTERFACE,
    "line": LINE,
    "router": ROUTER,
}
SUFFIX = {
    "user": ">", "exec": "#", "config": "(config)#", "if": "(config-if)#",
    "line": "(config-line)#", "router": "(config-router)#",
}
# What a session's state remembers in a submode.
SUBMODE_KEYS = ("iface", "line", "pid")

# Mode name → (its command tree, the Terminal state that puts a session in
# it), for help and tests/test_sim_help.py.
HELP = {
    "user": (USER_EXEC, {"mode": "user"}),
    "exec": (EXEC, {"mode": "exec"}),
    "config": (CONFIG, {"mode": "config"}),
    "interface": (INTERFACE, {"mode": "if", "iface": "FastEthernet0/0"}),
    "line": (LINE, {"mode": "line", "line": "vty 0 4"}),
    "router": (ROUTER, {"mode": "router", "pid": "1"}),
}

State = dict[str, Any]


# ---- the World's hooks ----------------------------------------------------------


def load(config: list[str]) -> IosConfig:
    """The configuration a stored list of lines describes. An interface or
    line block starts from scratch; lines the Simulator can't read are
    skipped."""
    cfg = IosConfig()
    st: State = {"mode": "config"}
    for raw in config:
        line = raw.rstrip()
        if not line.strip():
            continue
        if not line.startswith(" "):
            st = {"mode": "config"}
            words = line.split()
            if words[0] == "interface" and len(words) == 2:
                name = canonical_iface(words[1]) or words[1]
                cfg.interfaces[name] = IosIface(name)
            elif words[0] == "line":
                _blank_lines(cfg, " ".join(words[1:]))
        _step(cfg, st, line.strip(), "", world=None, device="")
    return cfg


def _blank_lines(cfg: IosConfig, which: str) -> None:
    keys = {"vty 0 15": ["vty 0 4", "vty 5 15"], "console 0": ["con 0"]}.get(which, [which])
    for k in keys:
        cfg.lines[k] = LineCfg(stopbits=k in ("con 0", "aux 0"))


def dump(cfg: IosConfig) -> list[str]:
    return stored(cfg)


def state(name: str, cfg: IosConfig, linked: list[str]) -> DeviceState:
    ifaces = {
        n: Iface(n, list(i.addresses), not i.shutdown, i.description, i.loopback, i.ip_mtu or 1500)
        for n, i in cfg.interfaces.items()
    }
    routes = [
        StaticRoute(
            r.prefix,
            next_hop=r.next_hop,
            iface=None if r.iface == "Null0" else r.iface,
            blackhole=r.iface == "Null0",
            distance=r.distance or 1,
        )
        for r in cfg.routes
    ]
    return DeviceState(
        cfg.host(name), ifaces, routes, ospf=to_model(cfg), carrier_unlinked=True, resolve_via_default=False
    )


def mac(world: "World", device: str, iface: str) -> str:
    return ios_show.mac(device, iface)


def link_iface(name: str) -> str:
    """A Link's port name as this Device knows it (`Fa0/0` → `FastEthernet0/0`)."""
    return canonical_iface(name) or name


# ---- one line --------------------------------------------------------------------


@dataclass
class Step:
    out: str = ""
    # IOS refused the line ("invalid"), or the Simulator can't do it
    # ("unsupported").
    error: Optional[str] = None
    closed: bool = False


def prompt(cfg: IosConfig, st: State, default_host: str) -> str:
    return cfg.host(default_host) + SUFFIX[st.get("mode", "user")]


def _ctx(cfg: IosConfig) -> Ctx:
    return Ctx(tuple(sorted(cfg.interfaces)))


def _expand_do(text: str, mode: str) -> tuple[str, Node]:
    """`do ...` as `do-exec ...`, and the tree to match the line with."""
    toks = tokens(text)
    if toks and toks[0][1].lower() in ("do", "do-exec"):
        word = toks[0]
        return text[: word[0]] + "do-exec" + text[word[0] + len(word[1]) :], _DO_TREE
    return text, TREES[mode]


def _error(err: Error, line: str, mode: str, pr: str) -> Step:
    if err.kind == "unsupported":
        return Step(UNSUPPORTED.format(line.strip()), "unsupported")
    if err.kind == "ambiguous":
        return Step(f'% Ambiguous command:  "{line.strip()}"', "invalid")
    exec_mode = mode in ("user", "exec")
    if err.kind == "incomplete":
        toks = tokens(line)
        if exec_mode and len(toks) == 1 and "show".startswith(toks[0][1].lower()):
            return Step('% Type "show ?" for a list of subcommands', "invalid")
        return Step((f"{line}\n" if exec_mode else "") + "% Incomplete command.\n", "invalid")
    if exec_mode:
        return Step(f"{line}\n{' ' * err.pos}^\n{INVALID}\n", "invalid")
    return Step(f"{' ' * (len(pr) + err.pos)}^\n{INVALID}\n", "invalid")


def _step(cfg: IosConfig, st: State, line: str, pr: str, world: Optional["World"], device: str) -> Step:
    """Answer one line in mode `st` (changed in place), applying a
    configuration line to `cfg` (changed in place)."""
    mode = st.get("mode", "user")
    if mode in ("user", "exec"):
        m = match(TREES[mode], line, _ctx(cfg))
        if isinstance(m, Error):
            return _error(m, line, mode, pr)
        return _exec(cfg, st, m, line, world, device)
    text, tree = _expand_do(line, mode)
    m = match(tree, text, _ctx(cfg))
    if isinstance(m, Error) and mode != "config":
        # IOS tries a line a submode doesn't take in global configuration.
        top = match(TREES["config"], text, _ctx(cfg))
        if not isinstance(top, Error):
            st.clear()
            st["mode"], m = "config", top
            mode = "config"
    if isinstance(m, Error):
        return _error(m, line, mode, pr)
    if m.path and m.path[0][0].word == "do-exec":
        sub = Match(m.path[1:], m.pipe)
        return _exec(cfg, {"mode": "exec"}, sub, line, world, device)
    if m.key == "end":
        st.clear()
        st["mode"] = "exec"
        return Step()
    key = m.key
    if mode == "config" and key.removeprefix("no ").startswith("router ospf "):
        res = router_ospf(cfg, m, line, key.startswith("no "))
    elif mode == "config":
        res = apply_config(cfg, m, line)
        res.out = res.out.replace("{host}", cfg.host(device))
    elif mode == "if" and key.startswith(("ip ospf ", "no ip ospf ")):
        res = apply_iface_ospf(cfg, st["iface"], m, line)
    elif mode == "if":
        res = apply_iface(cfg, st["iface"], m)
    elif mode == "router":
        res = apply_router(cfg, m, line)
    else:
        res = apply_line(cfg, st["line"], m)
    return _applied(st, res)


def _applied(st: State, res: Applied) -> Step:
    if res.mode is not None:
        st.clear()
        st["mode"] = res.mode[0]
        if len(res.mode) > 1:
            st[{"if": "iface", "line": "line", "router": "pid"}[res.mode[0]]] = res.mode[1]
    error = "unsupported" if res.unsupported else "invalid" if res.error else None
    return Step(res.out, error)


# ---- EXEC ------------------------------------------------------------------------


def _exec(cfg: IosConfig, st: State, m: Match, line: str, world: Optional["World"], device: str) -> Step:
    key = m.key
    if key in ("exit", "logout"):
        return Step(closed=True)
    if key == "enable":
        st["mode"] = "exec"
        return Step()
    if key == "disable":
        st["mode"] = "user"
        return Step()
    if key == "configure terminal":
        if world is None:
            return Step(NEEDS_CONFIG, "unsupported")
        st.clear()
        st["mode"] = "config"
        return Step(CONFIG_HINT)
    if key.startswith("terminal "):
        return Step()
    if key in ("write", "write memory"):
        return Step("Building configuration...\n[OK]")
    if key == "copy running-config startup-config":
        return Step("Destination filename [startup-config]? \nBuilding configuration...\n[OK]")
    if world is None:
        return Step(UNSUPPORTED.format(line.strip()), "unsupported")
    w = world.with_tree(device, cfg)
    if key.startswith("ping ") or key.startswith("traceroute "):
        return _probe(cfg, w, device, m)
    out = _show(cfg, st, w, device, m)
    if out is None:
        return Step(UNSUPPORTED.format(line.strip()), "unsupported")
    return Step(run_pipe(m.pipe, out))


def _show(cfg: IosConfig, st: State, world: "World", device: str, m: Match) -> Optional[str]:
    net = world.network()
    host = cfg.host(device)
    key = m.key
    iface = next((v for n, v in m.path if n.kind.startswith("iface")), None)
    if key == "show running-config":
        return ios_show.show_running(cfg, host)
    if key == "show running-config interface INTERFACE":
        return ios_show.show_running_interface(cfg, iface)
    if key == "show startup-config":
        return ios_show.show_startup(cfg, host)
    if key == "show version":
        return ios_show.version(host)
    if key == "show privilege":
        return f"Current privilege level is {15 if st.get('mode') == 'exec' else 1}"
    if key == "show ip interface brief":
        return ios_show.ip_interface_brief(cfg, net, device)
    if key.startswith("show ip interface"):
        return ios_show.ip_interface(cfg, net, device, iface)
    if key.startswith("show interfaces"):
        return ios_show.interfaces(cfg, net, device, iface)
    if key in ("show arp", "show ip arp"):
        return ios_show.arp(world, cfg, device)
    if key.startswith("show cdp neighbors"):
        return ios_show.cdp_neighbors(world, device, iface, m.has("detail"))
    if key == "show ip route":
        return ios_show.ip_route(cfg, net, device)
    if key == "show ip route connected":
        return ios_show.ip_route(cfg, net, device, {"C", "L"})
    if key.startswith("show ip route ospf"):
        v = m.values()
        if v and (cfg.ospf is None or int(v[0]) != cfg.ospf.pid):
            return ios_show.ip_route(cfg, net, device, set())
        return ios_show.ip_route(cfg, net, device, {"O"})
    if key.startswith(("show ip ospf", "show ip protocols")):
        return ios_ospf_show.show(cfg, net, device, m)
    if key == "show ip route static":
        return ios_show.ip_route(cfg, net, device, {"S"})
    if key.startswith("show ip route Hostname or A.B.C.D"):
        v = m.values()
        return ios_show.ip_route_entry(cfg, net, device, v[0], v[1] if len(v) > 1 else None)
    return None


def _source(cfg: IosConfig, world: "World", device: str, m: Match) -> tuple[Optional[IPv4Address], Optional[str]]:
    """The `source` option as an address, or IOS's complaint about it."""
    net = world.network()
    for i, (n, _) in enumerate(m.path):
        if n.word != "source" or n.kind:
            continue
        node, value = m.path[i + 1]
        if node.kind == "ip":
            addr = IPv4Address(value)
            if addr not in net.local_addresses(device):
                return None, "% Invalid source address- IP address not on any of our up interfaces"
            return addr, None
        dev_iface = net.states[device].interfaces.get(value)
        if dev_iface is None or not dev_iface.addresses or not net.oper_up(device, dev_iface):
            return None, "% Invalid source interface - IP not enabled or interface is down"
        return dev_iface.addresses[0].ip, None
    return None, None


def _probe(cfg: IosConfig, world: "World", device: str, m: Match) -> Step:
    host = m.values()[0]
    if not is_ip(host):
        return Step("% Unrecognized host or address, or protocol not running.\n")
    source, complaint = _source(cfg, world, device, m)
    if complaint:
        return Step(complaint)
    net = world.network()
    dst = IPv4Address(host)
    if m.path[0][0].word == "traceroute":
        return Step(ios_probes.traceroute(net, device, dst, source))
    repeat = int(m.value("repeat") or 5)
    size = int(m.value("size") or 100)
    return Step(ios_probes.ping(net, device, dst, repeat, size, source))


def probe(world: "World", device: str, line: str) -> Optional[tuple[IPv4Address, Optional[IPv4Address]]]:
    """What a `ping`/`traceroute` line probes: (destination, source)."""
    cfg: IosConfig = world.tree(device)
    m = match(EXEC, line, _ctx(cfg))
    if isinstance(m, Error) or not (m.key.startswith("ping ") or m.key.startswith("traceroute ")):
        return None
    host = m.values()[0]
    if not is_ip(host):
        return None
    source, complaint = _source(cfg, world, device, m)
    if complaint:
        return None
    return ipaddress.IPv4Address(host), source


# ---- Batches -----------------------------------------------------------------------


def run_show(world: "World", device: str, line: str) -> str:
    cfg: IosConfig = world.tree(device)
    if line.rstrip().endswith("?"):
        return help_text(EXEC, line.rstrip()[:-1], _ctx(cfg))
    st: State = {"mode": "exec"}
    step = _step(cfg.copy(), st, line.strip(), "", world, device)
    if st.get("mode") not in ("exec", "user"):
        return NEEDS_CONFIG
    return step.out


def run_config(world: "World", device: str, commands: list[str]) -> tuple[str, Optional[str], Optional[IosConfig]]:
    """Apply a `config` Batch as if typed after `configure terminal`. A line
    the Simulator doesn't model rejects the whole Batch; a line IOS refuses
    prints its error and the rest still apply, as on a real router, but the
    Batch fails."""
    original: IosConfig = world.tree(device)
    cfg = original.copy()
    st: State = {"mode": "config"}
    lines = ["configure terminal", CONFIG_HINT]
    first_error: Optional[str] = None
    for cmd in commands:
        text = cmd.strip()
        if not text or text.startswith("!"):
            continue
        pr = prompt(cfg, st, device)
        lines.append(pr + text)
        if _is_configure(text):
            # The Batch already runs in configuration mode; entering it again
            # (from anywhere) is harmless.
            st.clear()
            st["mode"] = "config"
            continue
        step = _step(cfg, st, text, pr, world, device)
        if step.out:
            lines.append(step.out.rstrip("\n"))
        if step.error == "unsupported":
            lines.append(REJECTED)
            return "\n".join(lines), step.out.strip().splitlines()[0], None
        if step.error and first_error is None:
            first_error = f"{text}: {_summary(step.out)}"
        if step.closed:
            break
    return "\n".join(lines), first_error, (cfg if cfg != original else None)


def _is_configure(text: str) -> bool:
    m = match(EXEC, text)
    return not isinstance(m, Error) and m.key == "configure terminal"


def _summary(out: str) -> str:
    rows = [r.strip() for r in out.strip().splitlines() if r.strip() and r.strip() != "^"]
    return rows[-1] if rows else "refused"


# ---- the Terminal --------------------------------------------------------------------


def run_line(world: "World", device: str, state: State, line: str) -> tuple[str, str, State, Optional[IosConfig], bool]:
    """Answer one typed line: (output, next prompt, next state, the new
    configuration if the line changed it, session closed)."""
    cfg: IosConfig = world.tree(device)
    st: State = {"mode": state.get("mode") or "user"}
    for k in SUBMODE_KEYS:
        if k in state:
            st[k] = state[k]
    if st["mode"] == "if" and st.get("iface") not in cfg.interfaces:
        st = {"mode": "config"}
    if st["mode"] == "router" and (cfg.ospf is None or str(cfg.ospf.pid) != st.get("pid")):
        st = {"mode": "config"}
    pr = prompt(cfg, st, device)
    text = line.strip()
    if not text:
        return "", pr, st, None, False
    work = cfg.copy()
    step = _step(work, st, text, pr, world, device)
    changed = work if work != cfg else None
    if step.closed:
        return "", "", st, changed, True
    return step.out, prompt(work, st, device), st, changed, False


def complete(world: "World", device: str, state: State, line: str) -> str:
    """What the `?` key lists after `line` in a session in `state`."""
    cfg: IosConfig = world.tree(device)
    mode = state.get("mode") or "user"
    if mode in ("user", "exec"):
        return help_text(TREES[mode], line, _ctx(cfg))
    text, tree = _expand_do(line, mode)
    return help_text(tree, text, _ctx(cfg))
