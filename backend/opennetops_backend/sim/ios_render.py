"""A simulated Cisco 7200's configuration as IOS prints it (`show
running-config`), and as it is stored on the Node (only what differs from
the factory configuration). The layout, `!` lines included, is the lab
7200's (tests/fixtures/ios-real.json)."""

from __future__ import annotations

from typing import Optional

from .ios_config import (
    PORTS,
    IosConfig,
    IosIface,
    LineCfg,
    factory_lines,
    sort_key,
    untype7,
)
from .ios_ospf_render import iface_ospf_lines, router_lines

# What each port adapter adds to its interfaces' blocks.
_HARDWARE = {
    "FastEthernet0/0": ["duplex full"],
    "GigabitEthernet3/0": ["negotiation auto"],
}
_AUTO = ["speed auto", "duplex auto"]


def _secret(kind: str, value: str, encrypt: bool) -> str:
    """How a user's or the enable password shows: secrets as stored (5),
    passwords in clear (0) or type 7 with password encryption on."""
    if kind == "secret":
        return value
    return f"7 {value}" if encrypt else untype7(value)


def iface_lines(cfg: IosConfig, i: IosIface, hardware: bool = True) -> list[str]:
    """The interface's block. `hardware` is how IOS prints it; without, the
    stored form: no port adapter lines, and the primary address first."""
    out = [f"interface {i.name}"]
    if i.description:
        out.append(f" description {i.description}")
    sec = [f" ip address {a.ip} {a.netmask} secondary" for a in i.secondary]
    first = [f" ip address {i.primary.ip} {i.primary.netmask}"] if i.primary else []
    out += sec + first if hardware else first + sec
    if hardware and not sec and not first:
        out.append(" no ip address")
    if i.ip_mtu is not None:
        out.append(f" ip mtu {i.ip_mtu}")
    out += iface_ospf_lines(cfg, i.ospf)
    if i.shutdown:
        out.append(" shutdown")
    if hardware and not i.loopback:
        out += [f" {w}" for w in _HARDWARE.get(i.name, _AUTO)]
    return out


def _line_body(cfg: IosConfig, line: LineCfg, vty: bool) -> list[str]:
    out = []
    if line.exec_timeout is not None:
        out.append(f" exec-timeout {line.exec_timeout[0]} {line.exec_timeout[1]}")
    if line.privilege is not None:
        out.append(f" privilege level {line.privilege}")
    if line.password is not None:
        out.append(f" password {_secret('password', line.password, cfg.password_encryption)}")
    if line.logging_sync:
        out.append(" logging synchronous")
    if line.login == "local":
        out.append(" login local")
    elif line.login == "login":
        out.append(" login")
    elif vty:
        out.append(" no login")
    if line.transport:
        out.append(f" transport input {line.transport}")
    if line.stopbits:
        out.append(" stopbits 1")
    return out


def _users(cfg: IosConfig) -> list[str]:
    out = []
    for name, u in cfg.users.items():
        priv = f" privilege {u.privilege}" if u.privilege is not None else ""
        out.append(f"username {name}{priv} {u.kind} {_secret(u.kind, u.value, cfg.password_encryption)}")
    return out


def running_config(cfg: IosConfig, default_host: str) -> str:
    """The configuration `show running-config` prints, from the first `!`
    to `end`."""
    out = ["!", "version 15.2", "service timestamps debug datetime msec", "service timestamps log datetime msec"]
    if cfg.password_encryption:
        out.append("service password-encryption")
    out += ["!", f"hostname {cfg.host(default_host)}", "!", "boot-start-marker", "boot-end-marker", "!", "!"]
    enable = []
    if cfg.enable_secret:
        enable.append(f"enable secret {cfg.enable_secret}")
    if cfg.enable_password:
        enable.append(f"enable password {_secret('password', cfg.enable_password, cfg.password_encryption)}")
    out += enable + ["!", "no aaa new-model", "no ip icmp rate-limit unreachable"] + ["!"] * 6
    out.append("no ip domain lookup")
    if cfg.domain:
        out.append(f"ip domain name {cfg.domain}")
    out += ["ip cef", "no ipv6 cef", "!", "!", "multilink bundle-name authenticated"]
    out += ["!"] * 7 + _users(cfg) + ["!"] * 5
    out.append("ip tcp synwait-time 5")
    if cfg.ssh_version:
        out.append(f"ip ssh version {cfg.ssh_version}")
    out += ["! "] + ["!"] * 8
    for name in sorted(cfg.interfaces, key=sort_key):
        out += iface_lines(cfg, cfg.interfaces[name]) + ["!"]
    if cfg.ospf is not None:
        out += router_lines(cfg) + ["!"]
    out += ["ip forward-protocol nd", "!", "!", "no ip http server", "no ip http secure-server"]
    out += [r.line() for r in sorted_routes(cfg)]
    out += ["!"] * 4 + ["control-plane", "!"]
    if cfg.banner is not None:
        out.append(f"banner motd ^C{cfg.banner}^C")
    out.append("!")
    for key, line in _all_lines(cfg):
        out += [f"line {key}"] + _line_body(cfg, line, key.startswith("vty"))
    out += ["!", "!", "end"]
    return "\n".join(out) + "\n"


def _all_lines(cfg: IosConfig) -> list[tuple[str, LineCfg]]:
    order = ["con 0", "aux 0", "vty 0 4"]
    rest = sorted((k for k in cfg.lines if k not in order), key=lambda k: [int(x) for x in k.split()[1:]])
    return [(k, cfg.lines[k]) for k in order + rest if k in cfg.lines]


def sorted_routes(cfg: IosConfig) -> list:
    return sorted(
        cfg.routes,
        key=lambda r: (int(r.prefix.network_address), r.prefix.prefixlen),
    )


def config_bytes(text: str) -> int:
    """What IOS counts in `Current configuration : N bytes`."""
    return len(text) + 1


def interface_config(cfg: IosConfig, name: str) -> str:
    body = "\n".join(["!"] + iface_lines(cfg, cfg.interfaces[name]) + ["end"]) + "\n"
    return f"Building configuration...\n\nCurrent configuration : {config_bytes(body)} bytes\n{body}"


# ---- stored form -------------------------------------------------------------


def stored(cfg: IosConfig) -> list[str]:
    """The configuration as kept on the Node: what differs from factory."""
    out: list[str] = []
    if cfg.hostname:
        out.append(f"hostname {cfg.hostname}")
    if cfg.password_encryption:
        out.append("service password-encryption")
    if cfg.enable_secret:
        out.append(f"enable secret {cfg.enable_secret}")
    if cfg.enable_password:
        out.append(f"enable password 7 {cfg.enable_password}")
    if cfg.domain:
        out.append(f"ip domain name {cfg.domain}")
    for name, u in cfg.users.items():
        priv = f" privilege {u.privilege}" if u.privilege is not None else ""
        out.append(f"username {name}{priv} {u.kind} {u.value if u.kind == 'secret' else '7 ' + u.value}")
    if cfg.ssh_version:
        out.append(f"ip ssh version {cfg.ssh_version}")
    if cfg.rsa_modulus:
        out.append(f"crypto key generate rsa modulus {cfg.rsa_modulus}")
    for name in sorted(cfg.interfaces, key=sort_key):
        i = cfg.interfaces[name]
        factory = name in PORTS and i == IosIface(name, shutdown=True)
        if not factory:
            out += iface_lines(cfg, i, hardware=False)
    out += [r.line() for r in sorted_routes(cfg)]
    out += router_lines(cfg, stored=True)
    if cfg.banner is not None:
        out.append(f"banner motd ^C{cfg.banner}^C")
    defaults = factory_lines()
    for key, line in _all_lines(cfg):
        if defaults.get(key) != line:
            out += [f"line {key}"] + _stored_line(line, defaults.get(key))
    return out


def _stored_line(line: LineCfg, default: Optional[LineCfg]) -> list[str]:
    """A line block's settings, as commands that rebuild it from blank."""
    out = []
    if line.exec_timeout is not None:
        out.append(f" exec-timeout {line.exec_timeout[0]} {line.exec_timeout[1]}")
    if line.privilege is not None:
        out.append(f" privilege level {line.privilege}")
    if line.password is not None:
        out.append(f" password 7 {line.password}")
    if line.logging_sync:
        out.append(" logging synchronous")
    out.append({"local": " login local", "login": " login", None: " no login"}[line.login])
    if line.transport:
        out.append(f" transport input {line.transport}")
    return out
