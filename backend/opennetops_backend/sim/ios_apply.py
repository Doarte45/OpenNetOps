"""What a simulated IOS router's configuration-mode commands do to its
configuration, and what IOS prints when it refuses one (as the lab 7200
prints it, tests/fixtures/ios-real.json)."""

from __future__ import annotations

from dataclasses import dataclass
from ipaddress import IPv4Address
from typing import Optional

from .ios_cli import Match
from .ios_config import (
    PORTS,
    IosConfig,
    IosIface,
    IosRoute,
    LineCfg,
    User,
    interface,
    mask_error,
    md5_secret,
    overlap,
    own_addresses,
    route_prefix,
    type7,
)
from .ios_grammar import NEXT_HOP_HELP

UNSUPPORTED = "% [simulated] command not supported: {}"


@dataclass
class Applied:
    out: str = ""
    # IOS refused the command and printed why.
    error: bool = False
    # The Simulator doesn't model it.
    unsupported: bool = False
    # The mode it leaves the session in: ("config",), ("if", name),
    # ("line", key), ("exec",); None to stay.
    mode: Optional[tuple[str, ...]] = None


def _err(text: str) -> Applied:
    return Applied(text, error=True)


def _password(text: str) -> tuple[str, str]:
    """`[0|5|7] VALUE` → (kind digit, value)."""
    head, _, rest = text.partition(" ")
    if head in ("0", "5", "7") and rest:
        return head, rest.strip()
    return "0", text


def apply_config(cfg: IosConfig, m: Match, line: str) -> Applied:
    key = m.key
    v = m.values()
    if key == "hostname WORD":
        cfg.hostname = v[0]
    elif key.startswith("interface "):
        name = v[0]
        if name not in cfg.interfaces:
            cfg.interfaces[name] = IosIface(name)
        return Applied(mode=("if", name))
    elif key.startswith("ip route "):
        return _ip_route(cfg, m, negate=False)
    elif key in ("ip domain name WORD", "ip domain-name WORD"):
        cfg.domain = v[0]
    elif key == "ip ssh version <1-2>":
        cfg.ssh_version = int(v[0])
        if not cfg.rsa_modulus:
            return Applied("Please create RSA keys to enable SSH (and of atleast 768 bits for SSH v2).")
    elif key.startswith("enable secret"):
        kind, value = ("5", v[0]) if key == "enable secret 5 WORD" else ("0", v[0])
        if key == "enable secret LINE":
            kind, value = _password(v[0])
        cfg.enable_secret = f"5 {value}" if kind == "5" else md5_secret(value)
    elif key.startswith("enable password"):
        kind, value = _password(v[0]) if key == "enable password LINE" else (key.split()[2], v[0])
        cfg.enable_password = value if kind == "7" else type7(value)
    elif key.startswith("username "):
        return _username(cfg, m)
    elif key == "service password-encryption":
        cfg.password_encryption = True
    elif key == "banner motd LINE":
        text = v[0]
        delim, body = text[0], text[1:]
        if delim == "^" and body.startswith("C"):
            delim, body = "^C", body[1:]
        if delim not in body:
            return Applied(UNSUPPORTED.format(line.strip()) + " (a banner must open and close on one line)", unsupported=True)
        cfg.banner = body.split(delim, 1)[0]
    elif key.startswith("line "):
        return _line(cfg, m)
    elif key == "crypto key generate rsa modulus <360-4096>":
        if not cfg.domain:
            return _err("% Please define a domain-name first.")
        bits = int(v[0])
        cfg.rsa_modulus = bits
        return Applied(
            f"The name for the keys will be: {cfg.hostname or '{host}'}.{cfg.domain}\n\n"
            f"% The key modulus size is {bits} bits\n"
            f"% Generating {bits} bit RSA keys, keys will be non-exportable...\n"
            "[OK] (elapsed time was 1 seconds)\n"
        )
    elif key.startswith("no "):
        return _no(cfg, m)
    elif key in ("end",):
        return Applied(mode=("exec",))
    elif key == "exit":
        return Applied(mode=("exec",))
    else:
        return Applied(UNSUPPORTED.format(line.strip()), unsupported=True)
    return Applied()


def _username(cfg: IosConfig, m: Match) -> Applied:
    v = m.values()
    name = v[0]
    priv = int(m.value("<0-15>")) if m.has("privilege") else None
    kind = "secret" if m.has("secret") else "password"
    if m.has("5"):
        value = f"5 {v[-1]}"
    elif m.has("7"):
        value = v[-1]
    else:
        digit, clear = _password(v[-1]) if not m.has("0") else ("0", v[-1])
        if kind == "secret":
            value = f"5 {clear}" if digit == "5" else md5_secret(clear)
        else:
            value = clear if digit == "7" else type7(clear)
    cfg.users[name] = User(priv, kind, value)
    return Applied()


def _line(cfg: IosConfig, m: Match) -> Applied:
    v = [int(x) for x in m.values()]
    if m.has("vty"):
        first, last = (v + [v[0]])[:2]
        blocks = {(0, 4): ["vty 0 4"], (0, 15): ["vty 0 4", "vty 5 15"], (5, 15): ["vty 5 15"]}.get((first, last))
        if blocks is None:
            return Applied(UNSUPPORTED.format(f"line vty {first} {last}") + " (vty 0 4, 0 15 and 5 15 only)", unsupported=True)
        for b in blocks:
            cfg.lines.setdefault(b, LineCfg(login="login"))
        return Applied(mode=("line", ",".join(blocks)))
    return Applied(mode=("line", "con 0" if m.has("console") else "aux 0"))


def _ip_route(cfg: IosConfig, m: Match, negate: bool) -> Applied:
    v = m.values()
    prefix = route_prefix(v[0], v[1])
    if prefix is None:
        return _err("%Inconsistent address and mask")
    iface = next((val for n, val in m.path if n.kind == "iface0"), None)
    hop_text = next((val for n, val in m.path if n.word == "A.B.C.D" and n.help == NEXT_HOP_HELP), None)
    hop = IPv4Address(hop_text) if hop_text else None
    dist = m.value("<1-255>")
    route = IosRoute(prefix, iface, hop, int(dist) if dist else None)
    if negate:
        if iface is None and hop is None:
            kept = [r for r in cfg.routes if r.prefix != prefix]
        else:
            kept = [r for r in cfg.routes if not r.same(route)]
        if len(kept) == len(cfg.routes):
            return _err("%No matching route to delete")
        cfg.routes = kept
        return Applied()
    if hop is not None and hop in own_addresses(cfg):
        return _err("%Invalid next hop address (it's this router)")
    for i, r in enumerate(cfg.routes):
        if r.same(route):
            cfg.routes[i] = route
            return Applied()
    cfg.routes.append(route)
    return Applied()


def _no(cfg: IosConfig, m: Match) -> Applied:
    key = m.key[3:]
    v = m.values()
    if key == "hostname":
        cfg.hostname = None
    elif key.startswith("interface "):
        if v[0] in PORTS:
            return _err("% Removal of physical interfaces is not permitted")
        cfg.interfaces.pop(v[0], None)
    elif key.startswith("ip route "):
        return _ip_route(cfg, m, negate=True)
    elif key.startswith("ip domain"):
        cfg.domain = None
    elif key.startswith("ip ssh version"):
        cfg.ssh_version = None
    elif key == "enable secret":
        cfg.enable_secret = None
    elif key == "enable password":
        cfg.enable_password = None
    elif key.startswith("username "):
        cfg.users.pop(v[0], None)
    elif key == "service password-encryption":
        cfg.password_encryption = False
    elif key == "banner motd":
        cfg.banner = None
    else:
        return Applied(UNSUPPORTED.format(m.key), unsupported=True)
    return Applied()


def apply_iface(cfg: IosConfig, name: str, m: Match) -> Applied:
    i = cfg.interfaces[name]
    key = m.key
    v = m.values()
    if key.startswith("ip address A.B.C.D A.B.C.D"):
        bad = mask_error(v[0], v[1])
        if bad:
            return _err(bad)
        new = interface(v[0], v[1])
        other = overlap(cfg, name, new)
        if other:
            msg = f"% {new.network.network_address} overlaps with {other}"
            # The lab prints it twice for an interface that is shut down.
            return _err(f"{msg}\n{msg}" if i.shutdown else msg)
        if key.endswith("secondary"):
            if new not in i.secondary:
                i.secondary.append(new)
        else:
            i.primary = new
    elif key == "ip mtu <68-1500>":
        i.ip_mtu = int(v[0])
    elif key == "description LINE":
        i.description = v[0][:240]
    elif key == "shutdown":
        i.shutdown = True
    elif key == "no shutdown":
        i.shutdown = False
    elif key == "no description":
        i.description = ""
    elif key == "no ip mtu":
        i.ip_mtu = None
    elif key == "no ip address":
        i.primary, i.secondary = None, []
    elif key.startswith("no ip address A.B.C.D A.B.C.D"):
        target = interface(v[0], v[1])
        if key.endswith("secondary"):
            if target in i.secondary:
                i.secondary.remove(target)
        elif i.secondary:
            return _err("Must delete secondary before deleting primary")
        else:
            i.primary = None
    elif key == "exit":
        return Applied(mode=("config",))
    else:
        return Applied(UNSUPPORTED.format(key), unsupported=True)
    return Applied()


def apply_line(cfg: IosConfig, keys: str, m: Match) -> Applied:
    key = m.key
    v = m.values()
    if key == "exit":
        return Applied(mode=("config",))
    for k in keys.split(","):
        line = cfg.lines[k]
        if key.startswith("exec-timeout"):
            line.exec_timeout = (int(v[0]), int(v[1]) if len(v) > 1 else 0)
        elif key == "logging synchronous":
            line.logging_sync = True
        elif key == "login":
            line.login = "login"
        elif key == "login local":
            line.login = "local"
        elif key == "no login":
            line.login = None
        elif key == "password LINE":
            digit, value = _password(v[0])
            line.password = value if digit == "7" else type7(value)
        elif key == "no password":
            line.password = None
        elif key == "no exec-timeout":
            line.exec_timeout = None
        elif key == "privilege level <0-15>":
            line.privilege = int(v[0])
        elif key.startswith("transport input "):
            line.transport = key.split()[-1]
        else:
            return Applied(UNSUPPORTED.format(key), unsupported=True)
    return Applied()
