"""The VPCS front end of the Simulator: GNS3's Virtual PC, a host with one
interface, an address and a gateway.

VPCS has no configuration mode: `ip …` and `clear ip` take effect at once.
Its stored configuration is what VPCS's `save` writes (`ip 10.0.1.10
10.0.1.1 24`). Output matches real VPCS 0.8.4; see
backend/tests/fixtures/vpcs-real.json.
"""

from __future__ import annotations

import ipaddress
import re
import shlex
from dataclasses import dataclass
from ipaddress import IPv4Address, IPv4Interface
from typing import TYPE_CHECKING, Optional

from . import vpcs_help
from .help import plain
from .model import DeviceState, Iface, StaticRoute
from .network import Network, Trace

HELP = vpcs_help.HELP

if TYPE_CHECKING:
    from . import World

UNSUPPORTED = "% [simulated] command not supported: {}"
REJECTED = "% [simulated] batch rejected; the configuration was not changed"
SHOW_MODE_CHANGE = "% [simulated] `{}` changes the configuration; send it in a config Batch"
DEFAULT_IFACE = "eth0"
# VPCS's own commands: anything else is a "Bad command".
KNOWN = {"?", "!", "arp", "clear", "dhcp", "disconnect", "echo", "filter", "help", "history",
         "ip", "load", "ping", "quit", "relay", "rlogin", "save", "set", "show", "sleep",
         "trace", "version"}


@dataclass(frozen=True)
class VpcsConfig:
    address: Optional[IPv4Interface] = None
    gateway: Optional[IPv4Address] = None


def load(config: list[str]) -> VpcsConfig:
    cfg = VpcsConfig()
    for line in config:
        words = line.split()
        if words[:1] == ["ip"]:
            parsed = _parse_ip(words[1:])
            if isinstance(parsed, VpcsConfig):
                cfg = parsed
    return cfg


def dump(cfg: VpcsConfig) -> list[str]:
    if cfg.address is None:
        return []
    a = cfg.address
    gw = f" {cfg.gateway}" if cfg.gateway else ""
    return [f"ip {a.ip}{gw} {a.network.prefixlen}"]


def state(name: str, cfg: VpcsConfig, linked: list[str]) -> DeviceState:
    iface = linked[0] if linked else DEFAULT_IFACE
    routes = [StaticRoute(ipaddress.IPv4Network("0.0.0.0/0"), next_hop=cfg.gateway)] if cfg.gateway else []
    return DeviceState(
        hostname=name,
        interfaces={iface: Iface(iface, [cfg.address] if cfg.address else [])},
        static_routes=routes,
        forwarding=False,
    )


def _index(world: "World", device: str) -> int:
    return world.devices("vpcs").index(device)


def mac(world: "World", device: str, iface: str = "") -> str:
    return f"00:50:79:66:68:{_index(world, device):02x}"


# ---- ip ----------------------------------------------------------------------


def _is_mask(word: str) -> bool:
    try:
        return word.startswith("255.") and ipaddress.IPv4Network(f"0.0.0.0/{word}") is not None
    except ValueError:
        return False


def _parse_ip(args: list[str]) -> "VpcsConfig | str":
    """`ip ADDR[/LEN] [MASK|GATEWAY|LEN]...` → the new config, or VPCS's
    error message."""
    if not args:
        return "Invalid address"
    addr, _, length = args[0].partition("/")
    mask: Optional[str] = length or None
    gateway: Optional[str] = None
    for word in args[1:3]:
        if word.isdigit():
            mask = word
        elif _is_mask(word) and mask is None:
            mask = word
        else:
            gateway = word
    try:
        address = IPv4Interface(f"{addr}/{mask or 24}")
        gw = IPv4Address(gateway) if gateway else None
    except ValueError:
        return "Invalid address"
    if gw is not None and gw not in address.network:
        return "not same subnet"
    return VpcsConfig(address, gw)


def _owner(net: Network, device: str, ip: IPv4Address) -> Optional[tuple[str, str]]:
    """Another Device on this host's segment that already uses `ip`."""
    for iface in net.states[device].interfaces:
        for peer, peer_iface in net.peers(device, iface):
            st = net.states.get(peer)
            if st and peer_iface in st.interfaces and any(a.ip == ip for a in st.interfaces[peer_iface].addresses):
                return peer, peer_iface
    return None


def _set_ip(world: "World", device: str, cfg: VpcsConfig, args: list[str]) -> tuple[VpcsConfig, str]:
    parsed = _parse_ip(args)
    if isinstance(parsed, str):
        return cfg, parsed
    assert parsed.address is not None
    lines = ["Checking for duplicate address..."]
    owner = _owner(world.network(), device, parsed.address.ip)
    if owner is not None:
        peer_mac = world.front_end(owner[0]).mac(world, *owner)
        lines += [f"{parsed.address.ip} is being used by MAC {peer_mac}", "Address not changed"]
        return cfg, "\n".join(lines)
    gw = f" gateway {parsed.gateway}" if parsed.gateway else ""
    lines.append(f"{device} : {parsed.address.ip} {parsed.address.netmask}{gw}")
    return parsed, "\n".join(lines)


# ---- show ----------------------------------------------------------------------


def _ports(world: "World", device: str) -> tuple[int, str]:
    lport = 10008 + 2 * _index(world, device)
    return lport, f"127.0.0.1:{lport + 1}"


def _show_ip(world: "World", device: str, cfg: VpcsConfig) -> str:
    lport, rhost = _ports(world, device)
    return "\n".join([
        "",
        f"NAME        : {device}[1]",
        f"IP/MASK     : {cfg.address.with_prefixlen if cfg.address else '0.0.0.0/0'}",
        f"GATEWAY     : {cfg.gateway or '0.0.0.0'}",
        "DNS         : ",
        f"MAC         : {mac(world, device)}",
        f"LPORT       : {lport}",
        f"RHOST:PORT  : {rhost}",
        "MTU         : 1500",
    ])


def _link_local(m: str) -> str:
    b = [int(x, 16) for x in m.split(":")]
    eui = [b[0] ^ 0x02, b[1], b[2], 0xFF, 0xFE, b[3], b[4], b[5]]
    return f"{ipaddress.IPv6Address(bytes([0xFE, 0x80] + [0] * 6 + eui))}/64"


def _show(world: "World", device: str, cfg: VpcsConfig, dns: bool = False) -> str:
    lport, rhost = _ports(world, device)
    addr = cfg.address.with_prefixlen if cfg.address else "0.0.0.0/0"
    m = mac(world, device)
    if dns:
        return "\n".join(["", "NAME   IP/MASK              GATEWAY           MAC                DNS",
                          f"{device:<7}{addr:<21}{str(cfg.gateway or '0.0.0.0'):<18}{m}"])
    return "\n".join([
        "",
        "NAME   IP/MASK              GATEWAY           MAC                LPORT  RHOST:PORT",
        f"{device:<7}{addr:<21}{str(cfg.gateway or '0.0.0.0'):<18}{m:<19}{lport:<7}{rhost}",
        f"{'':<7}{_link_local(m)}",
    ])


VERSION = """
Welcome to Virtual PC Simulator, version 0.8.4
Dedicated to Daling.
Build time: Sep  2 2026 13:03:00
Copyright (c) 2007-2015, Paul Meng (mirnshi@gmail.com)
All rights reserved.

VPCS is free software, distributed under the terms of the "BSD" licence.
Source code and license can be found at vpcs.sf.net.
For more information, please visit wiki.freecode.com.cn."""


# ---- ping and trace -------------------------------------------------------------


def _rtt(hops: int, seq: int) -> str:
    return f"{0.35 + 0.42 * hops + 0.013 * (seq % 4):.3f}"


def _reply_ttl(net: Network, frm: str, device: str, addr: IPv4Address) -> Optional[int]:
    """The TTL a reply from `frm` arrives with, or None if it can't arrive."""
    back = net.trace(frm, addr)
    if back.outcome != "reached" or back.at != device:
        return None
    return 64 - max(len(back.hops) - 1, 0)


def _first_hop(cfg: VpcsConfig, dst: IPv4Address) -> Optional[IPv4Address]:
    assert cfg.address is not None
    return dst if dst in cfg.address.network else cfg.gateway


def _ping(world: "World", device: str, cfg: VpcsConfig, dst: IPv4Address, count: int) -> str:
    net = world.network()
    if cfg.address is None:
        return "\n" + "\n".join(f"{dst} icmp_seq={n} timeout" for n in range(1, count + 1))
    src = cfg.address.ip
    if dst == src:
        return "\n" + "\n".join(f"{dst} icmp_seq={n} ttl=64 time=0.001 ms" for n in range(1, count + 1))
    hop = _first_hop(cfg, dst)
    if hop is None:
        return "\nNo gateway found"
    fwd = net.trace(device, dst)
    if fwd.outcome == "host_unreachable" and fwd.at == device:
        return f"\nhost ({hop}) not reachable"
    lines = [""]
    ttl = _reply_ttl(net, fwd.at, device, src) if fwd.outcome in ("reached", "no_route") else None
    reporter = net.source_address(fwd.at, src) if fwd.outcome == "no_route" and ttl is not None else None
    for n in range(1, count + 1):
        if fwd.outcome == "reached" and ttl is not None:
            lines.append(f"84 bytes from {dst} icmp_seq={n} ttl={ttl} time={_rtt(2 * len(fwd.hops), n)} ms")
        elif fwd.outcome == "no_route" and ttl is not None:
            lines.append(f"*{reporter} icmp_seq={n} ttl={ttl} time={_rtt(2 * len(fwd.hops), n)} ms "
                         "(ICMP type:3, code:0, Destination network unreachable)")
        else:
            # Includes a router failing ARP: its "host unreachable" arrives
            # after VPCS has given up on the echo.
            lines.append(f"{dst} icmp_seq={n} timeout")
    if fwd.outcome == "left_simulation":
        lines.append(f"% [simulated] path leaves the simulation at {fwd.outside}")
    return "\n".join(lines)


def _stars(n: int) -> str:
    return f"{n:2d}     *  *  *"


def _trace(world: "World", device: str, cfg: VpcsConfig, dst: IPv4Address, max_hops: int) -> str:
    net = world.network()
    head = f"trace to {dst}, {max_hops} hops max, press Ctrl+C to stop"
    if cfg.address is None:
        return "\n".join([head] + [_stars(n) for n in range(1, max_hops + 1)])
    if _first_hop(cfg, dst) is None:
        return "No gateway found"
    src = cfg.address.ip
    fwd: Trace = net.trace(device, dst)
    lines = [head]
    for n, h in enumerate(fwd.hops[:max_hops], start=1):
        last = n == len(fwd.hops)
        back = _reply_ttl(net, h.device, device, src) is not None
        t = _rtt(2 * n, 0)
        if not back:
            lines.append(_stars(n))
        elif last and fwd.outcome == "reached":
            lines.append(f"{n:2d}   *{dst}   {t} ms (ICMP type:3, code:3, Destination port unreachable)")
            return "\n".join(lines)
        elif last and fwd.outcome == "no_route":
            lines.append(f"{n:2d}   *{h.address}   {t} ms (ICMP type:3, code:0, Destination network unreachable)  *")
            lines += [_stars(k) for k in range(n + 1, max_hops + 1)]
            return "\n".join(lines)
        else:
            lines.append(f"{n:2d}   {h.address}   {t} ms  {_rtt(2 * n, 1)} ms  {_rtt(2 * n, 2)} ms")
    n = len(fwd.hops) + 1
    if fwd.outcome == "left_simulation":
        lines.append(f"% [simulated] path leaves the simulation at {fwd.outside}")
        return "\n".join(lines)
    if fwd.outcome == "host_unreachable" and fwd.at != device and n + 1 <= max_hops:
        # ARP gives up at the router while the next probe is out; its "host
        # unreachable" lands one hop later.
        reporter = net.source_address(fwd.at, src)
        lines.append(_stars(n))
        lines.append(f"{n + 1:2d}   *{reporter}   58.755 ms (ICMP type:3, code:1, Destination host unreachable)")
        return "\n".join(lines)
    lines += [_stars(k) for k in range(n, max_hops + 1)]
    return "\n".join(lines)


# ---- the command line -----------------------------------------------------------


def _probe_args(words: list[str], flag: str, default: int) -> Optional[tuple[IPv4Address, int]]:
    try:
        dst = IPv4Address(words[1])
    except (ValueError, IndexError):
        return None
    rest = words[2:]
    if rest and (len(rest) != 2 or rest[0] != flag or not rest[1].isdigit()):
        return None
    return dst, max(1, min(int(rest[1]) if rest else default, 64))


def probe(world: "World", device: str, line: str) -> Optional[tuple[IPv4Address, Optional[IPv4Address]]]:
    """What a `ping`/`trace` command probes: (destination, source)."""
    words = line.split()
    cfg: VpcsConfig = world.tree(device)
    if words[:1] not in (["ping"], ["trace"]) or cfg.address is None:
        return None
    args = _probe_args(words, "-c" if words[0] == "ping" else "-m", 1)
    return (args[0], cfg.address.ip) if args else None


def _run(world: "World", device: str, cfg: VpcsConfig, line: str, may_change: bool) -> tuple[VpcsConfig, str, bool]:
    """Run one command: ``(config, output, supported)``."""
    try:
        words = shlex.split(line)
    except ValueError:
        words = line.split()
    if not words:
        return cfg, "", True
    verb = words[0]
    if words == ["?"] or verb == "help":
        return cfg, vpcs_help.commands_list(), True
    if words[-1] == "?" or words == ["ip"]:
        text = vpcs_help.syntax(words[:-1] if words[-1] == "?" else words)
        if text is not None:
            return cfg, text, True
    if verb == "ip" and words[1:2] not in (["dhcp"], ["auto"]) and not re.search(r":", line):
        if not may_change:
            return cfg, SHOW_MODE_CHANGE.format(line), True
        new, out = _set_ip(world, device, cfg, words[1:])
        return new, out, True
    if words == ["clear", "ip"]:
        if not may_change:
            return cfg, SHOW_MODE_CHANGE.format(line), True
        return VpcsConfig(), "IPv4 address/mask, gateway, DNS, and DHCP cleared", True
    if words == ["show", "ip"]:
        return cfg, _show_ip(world, device, cfg), True
    if words == ["show"]:
        return cfg, _show(world, device, cfg), True
    if words == ["show", "ip", "all"]:
        return cfg, _show(world, device, cfg, dns=True), True
    if words in (["show", "version"], ["version"]):
        return cfg, VERSION, True
    if words == ["save"]:
        return cfg, "Saving startup configuration to startup.vpc\n.  done", True
    if verb in ("ping", "trace"):
        args = _probe_args(words, "-c" if verb == "ping" else "-m", 5 if verb == "ping" else 8)
        if args is not None:
            run = _ping if verb == "ping" else _trace
            return cfg, run(world, device, cfg, *args), True
    if verb in ("ping", "trace") and len(words) > 1 and not re.fullmatch(r"[\d.]+", words[1]):
        return cfg, UNSUPPORTED.format(line) + " (only IPv4 addresses, no host names)", False
    if verb in KNOWN:
        return cfg, UNSUPPORTED.format(line), False
    return cfg, f'Bad command: "{line}". Use ? for help.', True


def run_show(world: "World", device: str, line: str) -> str:
    return plain(_run(world, device, world.tree(device), line, may_change=False)[1])


def run_config(world: "World", device: str, commands: list[str]) -> tuple[str, Optional[str], Optional[VpcsConfig]]:
    """Run a `config` Batch. VPCS applies each command at once; a command the
    Simulator doesn't model rejects the whole Batch."""
    original = cfg = world.tree(device)
    lines: list[str] = []
    for cmd in commands:
        lines.append(f"{device}> {cmd}")
        cfg, out, supported = _run(world, device, cfg, cmd, may_change=True)
        out = plain(out)
        if not supported:
            lines += [out, REJECTED]
            return "\n".join(lines), out, None
        lines.append(out)
        world = world.with_tree(device, cfg)
    return "\n".join(lines), None, (cfg if cfg != original else None)



def run_line(
    world: "World", device: str, state: dict, line: str
) -> tuple[str, str, dict, Optional[VpcsConfig], bool]:
    """Answer one line typed in a Terminal session: (output, next prompt,
    next state, the new configuration if the line changed it, closed).
    VPCS applies each change at once, so there is no state to carry."""
    prompt = f"{device}> "
    if line.split() in (["quit"], ["exit"]):
        return "", prompt, {}, None, True
    cfg = world.tree(device)
    new, out, _ = _run(world, device, cfg, line, may_change=True)
    return out, prompt, {}, (new if new != cfg else None), False
