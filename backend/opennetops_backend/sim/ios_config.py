"""A simulated Cisco 7200's configuration: what IOS keeps, the
configuration-mode commands that change it, and its stored form.

The stored form (on the Node) is the part of `show running-config` that
differs from the factory configuration, in IOS's own lines: an interface
block is stored whole when the interface differs from factory, and loading
one starts that interface from scratch (no shutdown, no address).
"""

from __future__ import annotations

import copy
import hashlib
import ipaddress
from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Interface, IPv4Network
from typing import Optional

from .ios_ospf import IfOspf, IosOspf

# The lab template's port adapters: C7200-IO-FE, PA-2FE-TX x2, PA-GE.
PORTS = (
    "FastEthernet0/0",
    "FastEthernet1/0",
    "FastEthernet1/1",
    "FastEthernet2/0",
    "FastEthernet2/1",
    "GigabitEthernet3/0",
)


@dataclass
class IosIface:
    name: str
    primary: Optional[IPv4Interface] = None
    # In the order added. IOS keeps them even without a primary.
    secondary: list[IPv4Interface] = field(default_factory=list)
    shutdown: bool = False
    description: str = ""
    ip_mtu: Optional[int] = None
    ospf: IfOspf = field(default_factory=IfOspf)

    @property
    def loopback(self) -> bool:
        return self.name.startswith("Loopback")

    @property
    def addresses(self) -> list[IPv4Interface]:
        """The addresses IP uses: none without a primary."""
        return [self.primary, *self.secondary] if self.primary else []


@dataclass
class IosRoute:
    prefix: IPv4Network
    iface: Optional[str] = None
    next_hop: Optional[IPv4Address] = None
    distance: Optional[int] = None

    def same(self, other: "IosRoute") -> bool:
        return (self.prefix, self.iface, self.next_hop) == (other.prefix, other.iface, other.next_hop)

    def line(self) -> str:
        words = ["ip route", str(self.prefix.network_address), str(self.prefix.netmask)]
        words += [w for w in (self.iface, str(self.next_hop) if self.next_hop else None) if w]
        if self.distance is not None:
            words.append(str(self.distance))
        return " ".join(words)


@dataclass
class User:
    privilege: Optional[int] = None
    kind: str = "secret"  # "secret" (stored as "5 <md5>") or "password" ("7 <xor>")
    value: str = ""


@dataclass
class LineCfg:
    exec_timeout: Optional[tuple[int, int]] = None
    privilege: Optional[int] = None
    password: Optional[str] = None  # type-7 form
    logging_sync: bool = False
    login: Optional[str] = None  # None, "login" or "local"
    transport: Optional[str] = None
    stopbits: bool = False  # con and aux print `stopbits 1`


def factory_lines() -> dict[str, LineCfg]:
    # The lab's console also has `privilege level 15`; a simulated console
    # opens in user EXEC instead, so it isn't shown.
    con = LineCfg(exec_timeout=(0, 0), logging_sync=True, stopbits=True)
    return {"con 0": con, "aux 0": copy.deepcopy(con), "vty 0 4": LineCfg(login="login")}


@dataclass
class IosConfig:
    hostname: Optional[str] = None
    interfaces: dict[str, IosIface] = field(
        default_factory=lambda: {p: IosIface(p, shutdown=True) for p in PORTS}
    )
    routes: list[IosRoute] = field(default_factory=list)
    domain: Optional[str] = None
    enable_secret: Optional[str] = None  # "5 $1$..."
    enable_password: Optional[str] = None  # type-7 form
    users: dict[str, User] = field(default_factory=dict)
    password_encryption: bool = False
    banner: Optional[str] = None
    lines: dict[str, LineCfg] = field(default_factory=factory_lines)
    ssh_version: Optional[int] = None
    rsa_modulus: Optional[int] = None
    ospf: Optional[IosOspf] = None
    # OSPF area (dotted) → how it was first typed, which is how IOS shows it.
    area_forms: dict[str, str] = field(default_factory=dict)

    def copy(self) -> "IosConfig":
        return copy.deepcopy(self)

    def host(self, default: str) -> str:
        return self.hostname or default


# ---- secrets ---------------------------------------------------------------

_B64 = "./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"


def md5_secret(clear: str) -> str:
    """A type-5 secret as IOS shows it. Not real MD5-crypt: deterministic,
    so the stored configuration doesn't change on every save, and the
    cleartext isn't kept."""
    digest = hashlib.sha256(clear.encode()).digest()
    salt = "".join(_B64[b % 64] for b in digest[:4])
    body = "".join(_B64[b % 64] for b in digest[4:26])
    return f"5 $1${salt}${body}"


_XLAT = b"dsfd;kfoA,.iyewrkldJKDHSUBsgvca69834ncxv9873254k;fg87"


def type7(clear: str) -> str:
    seed = 2
    out = f"{seed:02d}"
    for i, ch in enumerate(clear.encode()):
        out += f"{ch ^ _XLAT[(seed + i) % len(_XLAT)]:02X}"
    return out


def untype7(enc: str) -> str:
    try:
        seed = int(enc[:2])
        raw = bytes.fromhex(enc[2:])
    except ValueError:
        return enc
    return bytes(b ^ _XLAT[(seed + i) % len(_XLAT)] for i, b in enumerate(raw)).decode(errors="replace")


# ---- addresses ---------------------------------------------------------------


def mask_error(addr: str, mask: str) -> Optional[str]:
    """What IOS says about an address and mask it refuses, or None."""
    a, m = IPv4Address(addr), int(IPv4Address(mask))
    inv = (~m) & 0xFFFFFFFF
    if inv & (inv + 1):
        return f"Bad mask 0x{m:08X} for address {addr}"
    first = int(a) >> 24
    if first == 0 or first == 127 or first >= 224:
        return f"Not a valid host address - {addr}"
    plen = 32 - inv.bit_length()
    if plen <= 30 and (int(a) & inv) in (0, inv):
        return f"Bad mask /{plen} for address {addr}"
    return None


def interface(addr: str, mask: str) -> IPv4Interface:
    return IPv4Interface(f"{addr}/{mask}")


def overlap(cfg: IosConfig, name: str, new: IPv4Interface) -> Optional[str]:
    """The interface another address on `new`'s network is on."""
    for other in cfg.interfaces.values():
        if other.name == name:
            continue
        for a in ([other.primary] if other.primary else []) + other.secondary:
            if a.network.overlaps(new.network):
                return other.name
    return None


def route_prefix(addr: str, mask: str) -> Optional[IPv4Network]:
    try:
        return IPv4Network(f"{addr}/{mask}")
    except ValueError:
        return None


def own_addresses(cfg: IosConfig) -> set[IPv4Address]:
    return {a.ip for i in cfg.interfaces.values() for a in i.addresses}


def is_ipv4(text: str) -> bool:
    try:
        ipaddress.IPv4Address(text)
    except ValueError:
        return False
    return True


def sort_key(name: str) -> tuple:
    """IOS's interface order: loopbacks, then the port adapters by slot."""
    if name.startswith("Loopback"):
        return (0, int(name[8:] or 0), 0)
    return (1, PORTS.index(name) if name in PORTS else 99, 0)
