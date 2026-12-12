"""VyOS configuration tree for the Simulator: `set`/`delete` on a tree,
checked against VyOS's own grammar (vyos_grammar), and rendering it back as
`show configuration commands` / `show configuration`.

Every path VyOS accepts is stored. SCHEMA declares the subset the Simulator
gives behaviour to (`simulated`); the rest is kept and shown but changes
nothing in the simulated network.

A stored configuration is the list of `set` lines `show configuration
commands` would print (without derived lines such as `hw-id`), so it
round-trips exactly through the `.onops` file.
"""

from __future__ import annotations

import ipaddress
import re
import shlex
from dataclasses import dataclass
from functools import lru_cache
from typing import Callable, Optional, Union

from .model import DeviceState, Iface, StaticRoute
from .vyos_grammar.walk import PathError, Step, resolve

# ---- schema --------------------------------------------------------------
# A pattern is a sequence of tokens: a literal word, a TAG (a tag node's
# name, e.g. the `eth0` in `ethernet eth0`) or a VAL (a leaf value). Each
# validator returns an error message, or None when the value is acceptable.

Validator = Callable[[str], Optional[str]]


@dataclass(frozen=True)
class Tag:
    check: Validator


@dataclass(frozen=True)
class Val:
    check: Validator
    multi: bool = False


Token = Union[str, Tag, Val]


def _ipv4_cidr(v: str) -> Optional[str]:
    try:
        iface = ipaddress.ip_interface(v)
    except ValueError:
        return f"{v} is not a valid network interface address"
    if iface.version != 4:
        return UNSUPPORTED
    return None if "/" in v else f"{v} is not a valid network interface address"


def _ipv4_net(v: str) -> Optional[str]:
    try:
        net = ipaddress.ip_network(v, strict=False)
    except ValueError:
        return f"{v} is not a valid IPv4 prefix"
    if net.version != 4:
        return UNSUPPORTED
    return None if str(net) == v else f"{v} is not a valid IPv4 prefix"


def _ipv4_addr(v: str) -> Optional[str]:
    try:
        addr = ipaddress.ip_address(v)
    except ValueError:
        return f"{v} is not a valid IPv4 address"
    return UNSUPPORTED if addr.version != 4 else None


def _ethernet(v: str) -> Optional[str]:
    return None if re.fullmatch(r"eth\d+", v) else f"{v} is not a valid ethernet interface name"


def _loopback(v: str) -> Optional[str]:
    return None if v == "lo" else f"{v} is not a valid loopback interface name"


def _iface(v: str) -> Optional[str]:
    return None if re.fullmatch(r"eth\d+|lo", v) else f"{v} is not a valid interface name"


def _hostname(v: str) -> Optional[str]:
    # VyOS refuses a bad host name without an "Error:" line.
    return None if re.fullmatch(r"[A-Za-z0-9][-.A-Za-z0-9]{0,63}", v) else INVALID


def _text(v: str) -> Optional[str]:
    return None if len(v) <= 256 else INVALID


def _mtu(v: str) -> Optional[str]:
    ok = re.fullmatch(r"\d+", v) and 68 <= int(v) <= 16000
    return None if ok else OUT_OF_RANGE + SEP + "MTU must be between 68 and 16000"


def _any(v: str) -> Optional[str]:
    return None


# Sentinels a validator may answer: a value the Simulator doesn't model (an
# IPv6 address, say), as opposed to one VyOS itself refuses; and a refusal
# VyOS prints without an explanation.
UNSUPPORTED = "\0unsupported"
# A refusal is "<first part>" + SEP + "<last line>": VyOS prints the first
# part (an explanation, or nothing), then the last line where it usually
# says "Invalid value". A plain message means "Error: <message>".
SEP = "\x1f"
INVALID = SEP + "Invalid value"
OUT_OF_RANGE = "Number is not in any of allowed ranges"

# The paths the Simulator gives behaviour to. A path outside it (or a value
# a validator answers UNSUPPORTED for) is still stored if VyOS's grammar
# accepts it, but has no effect.
SCHEMA: list[tuple[Token, ...]] = [
    ("system", "host-name", Val(_hostname)),
    ("interfaces", "ethernet", Tag(_ethernet), "address", Val(_ipv4_cidr, multi=True)),
    ("interfaces", "ethernet", Tag(_ethernet), "description", Val(_text)),
    ("interfaces", "ethernet", Tag(_ethernet), "disable"),
    ("interfaces", "ethernet", Tag(_ethernet), "mtu", Val(_mtu)),
    ("interfaces", "loopback", Tag(_loopback), "address", Val(_ipv4_cidr, multi=True)),
    ("interfaces", "loopback", Tag(_loopback), "description", Val(_text)),
    ("protocols", "static", "route", Tag(_ipv4_net), "next-hop", Tag(_ipv4_addr)),
    ("protocols", "static", "route", Tag(_ipv4_net), "interface", Tag(_iface)),
    ("protocols", "static", "route", Tag(_ipv4_net), "blackhole"),
]

# What a Simulated device's password hash shows as (it has no real one).
PASSWORD_HASH = "$6$rounds=656000$simulated$0000000000000000000000000000000000000000000000000000000000000000000000000000000000000"

_DEFAULTS = """
service ntp allow-client address 127.0.0.0/8
service ntp allow-client address 169.254.0.0/16
service ntp allow-client address 10.0.0.0/8
service ntp allow-client address 172.16.0.0/12
service ntp allow-client address 192.168.0.0/16
service ntp allow-client address ::1/128
service ntp allow-client address fe80::/10
service ntp allow-client address fc00::/7
service ntp server time1.vyos.net
service ntp server time2.vyos.net
service ntp server time3.vyos.net
system config-management commit-revisions 100
system console device ttyS0 speed 115200
system login operator-group default command-policy allow *
system login user vyos authentication encrypted-password HASH
system login user vyos authentication plaintext-password
system option reboot-on-upgrade-failure 5
system syslog local facility all level info
system syslog local facility local7 level debug
"""


def _default_paths() -> list[tuple[str, ...]]:
    out = []
    for line in _DEFAULTS.strip().splitlines():
        words = line.replace("HASH", PASSWORD_HASH).split()
        out.append(tuple(words) + (("",) if words[-1] == "plaintext-password" else ()))
    return out


DEFAULTS = _default_paths()

# Secrets `show configuration` masks (`show configuration commands` doesn't).
MASKED = {"encrypted-password", "plaintext-password"}
# Leaves holding keys or passwords. vyos-1x marks none of them <secret/>, so
# the Simulator's own notes mask them by name.
SECRET_LEAVES = MASKED | {
    "auth-key", "client-secret", "crypt-key", "key", "master-key",
    "maxmind-license-key", "md5-key", "password", "pre-shared-secret",
    "preshared-key", "private-key", "secret", "shared-secret", "shared-secret-key",
}

Path = tuple[str, ...]


class ConfigError(Exception):
    """A `set`/`delete` VyOS itself would refuse; the message is VyOS's."""


class AlreadyExists(ConfigError):
    """`set` of a path that is already there: VyOS says so, nothing changes,
    and (unlike other errors) nothing has failed."""


class Unsupported(Exception):
    """A path in SCHEMA's shape whose value the Simulator doesn't model."""


_SCHEMA_INDEX: dict[tuple[str, int], list[tuple[Token, ...]]] = {}
_NATURAL_RE = re.compile(r"(\d+)")
_CURLY_SAFE_RE = re.compile(r"[\w.:/@+-]+")
_ETH_RE = re.compile(r"eth\d+")


def _build_schema_index(patterns: list[tuple[Token, ...]]) -> dict[tuple[str, int], list[tuple[Token, ...]]]:
    idx: dict[tuple[str, int], list[tuple[Token, ...]]] = {}
    for p in patterns:
        head = p[0] if p and isinstance(p[0], str) else ""
        idx.setdefault((head, len(p)), []).append(p)
    return idx


def _match(path: Path) -> tuple[Token, ...]:
    """The SCHEMA pattern `path` fully matches. Raises Unsupported when
    none does."""
    candidates = _SCHEMA_INDEX.get((path[0], len(path)), ()) if path else ()
    for pattern in candidates:
        ok = True
        for tok, word in zip(pattern, path, strict=True):
            if isinstance(tok, str):
                ok = tok == word
            else:
                ok = tok.check(word) is None
            if not ok:
                break
        if ok:
            return pattern
    raise Unsupported()


def simulated(path: Path) -> bool:
    """Whether the Simulator gives this stored path any behaviour."""
    try:
        _match(path)
        return True
    except Unsupported:
        return False


def _steps(path: Path, verb: str) -> list[Step]:
    try:
        return resolve(path, verb)
    except PathError as e:
        raise ConfigError(e.message[2:]) from None


@lru_cache(maxsize=8192)
def _roles(path: Path) -> tuple[Step, ...]:
    """The grammar steps of a stored (or derived) path, values unchecked."""
    return tuple(resolve(path, "show"))


def split_command(line: str) -> list[str]:
    """Words of a config command, honouring VyOS's quoting."""
    try:
        return shlex.split(line)
    except ValueError:
        raise ConfigError("Invalid command: unbalanced quotes")


# ---- the tree ------------------------------------------------------------


class ConfigTree:
    """A VyOS configuration as an ordered set of paths: leaf paths, plus
    paths to nodes created empty (`set protocols ospf`)."""

    def __init__(self, paths: Optional[list[Path]] = None) -> None:
        self._paths: list[Path] = list(paths or [])

    @classmethod
    def from_commands(cls, lines: list[str]) -> "ConfigTree":
        """Load a stored configuration. Lines that no longer parse are
        dropped rather than failing the whole Device."""
        tree = cls()
        for line in lines:
            try:
                words = split_command(line) if line.strip() else []
                if len(words) > 1 and words[0] == "set":
                    tree.set(tuple(words[1:]))
            except ConfigError:
                pass
        return tree

    def copy(self) -> "ConfigTree":
        return ConfigTree(self._paths)

    def paths(self) -> list[Path]:
        return list(self._paths)

    def simulated_view(self) -> "ConfigTree":
        """Only what the Simulator gives behaviour to: each path, or its
        longest simulated prefix (a static route's next-hop keeps working
        when it also carries a `distance` the Simulator ignores)."""
        out: list[Path] = []
        for p in self._paths:
            kept = next((p[:n] for n in range(len(p), 0, -1) if simulated(p[:n])), None)
            if kept is not None and kept not in out:
                out.append(kept)
        return ConfigTree(out)

    def unsimulated(self) -> list[Path]:
        return [p for p in self._paths if not simulated(p)]

    def __eq__(self, other: object) -> bool:
        return isinstance(other, ConfigTree) and sorted(self._paths) == sorted(other._paths)

    def set(self, path: Path) -> None:
        steps = _steps(path, "set")
        if self.has(path):
            raise AlreadyExists(f"Configuration path: [{' '.join(path)}] already exists")
        last = steps[-1]
        if last.role == "value" and not last.node.get("m"):
            # A single-valued leaf: the new value replaces the old one.
            self._paths = [p for p in self._paths if not (len(p) == len(path) and p[:-1] == path[:-1])]
        # A node created empty stops being stored on its own once it has content.
        self._paths = [p for p in self._paths if not (len(p) < len(path) and path[: len(p)] == p)]
        if not any(p[: len(path)] == path for p in self._paths):
            self._paths.append(path)

    def delete(self, path: Path) -> None:
        steps = _steps(path, "delete")
        kept = [p for p in self._paths if p[: len(path)] != path]
        if len(kept) == len(self._paths):
            what = "value" if steps and steps[-1].role == "value" else "node"
            raise ConfigError(f"Nothing to delete (the specified {what} does not exist)")
        self._paths = kept

    def values(self, prefix: Path) -> list[str]:
        """The words directly under `prefix`, in configuration order."""
        out: list[str] = []
        for p in self._paths:
            if len(p) > len(prefix) and p[: len(prefix)] == prefix and p[len(prefix)] not in out:
                out.append(p[len(prefix)])
        return out

    def has(self, path: Path) -> bool:
        return any(p[: len(path)] == path for p in self._paths)

    def value(self, path: Path) -> Optional[str]:
        vals = self.values(path)
        return vals[0] if vals else None


# ---- rendering -----------------------------------------------------------


def _natural(word: str) -> list:
    return [int(t) if t.isdigit() else t for t in _NATURAL_RE.split(word)]


def _ordered(paths: list[Path]) -> list[Path]:
    """VyOS order: nodes sorted naturally, a multi-valued leaf's values in
    the order they were set."""

    def key(item: tuple[int, Path]) -> list:
        i, p = item
        return [
            (0, i) if s.role == "value" and s.node.get("m") else (1, _natural(s.word))
            for s in _roles(p)
        ]

    return [p for _, p in sorted(enumerate(paths), key=key)]


def _quote(word: str) -> str:
    return "'" + word.replace("'", "'\\''") + "'"


def render_commands(
    tree: ConfigTree, derived: Optional[list[Path]] = None, mask: bool = False
) -> list[str]:
    """`show configuration commands` lines (leaf values quoted, tag names not).
    With `mask`, secret values (keys, passwords) print as asterisks."""
    out = []
    for p in _ordered(tree.paths() + list(derived or [])):
        steps = _roles(p)
        words = [_command_word(s, mask and i > 0 and steps[i - 1].word in SECRET_LEAVES) for i, s in enumerate(steps)]
        out.append("set " + " ".join(words))
    return out


def render_tree(tree: ConfigTree, derived: Optional[list[Path]] = None) -> str:
    """`show configuration`: the curly-brace form."""
    paths = _ordered(tree.paths() + list(derived or []))
    lines: list[str] = []

    def emit(prefix: Path, depth: int) -> None:
        seen: list[Path] = []
        for p in paths:
            if p[: len(prefix)] != prefix or len(p) <= len(prefix):
                continue
            steps = _roles(p)
            i = len(prefix)
            node = steps[i].node
            # A tag node and its value are one line: "ethernet eth0 {".
            step = 2 if node["k"] == "t" and i + 1 < len(p) else 1
            head = p[: i + step]
            if head in seen:
                continue
            seen.append(head)
            ind = "    " * depth
            words = " ".join(head[i:])
            if node["k"] == "l":
                values = [q[-1] for q in paths if q[: i + 1] == head and len(q) == i + 2]
                if not values:
                    lines.append(f"{ind}{words}")
                for v in values:
                    shown = "*" * 16 if node.get("s") or head[-1] in MASKED else _curly_value(v)
                    lines.append(f"{ind}{words} {shown}")
            elif any(q[: len(head)] == head and len(q) > len(head) for q in paths):
                lines.append(f"{ind}{words} {{")
                emit(head, depth + 1)
                lines.append(f"{ind}}}")
            else:
                lines.append(f"{ind}{words} {{\n{ind}}}")

    emit((), 0)
    return "\n".join(lines)


def _command_word(step: Step, secret: bool) -> str:
    if step.role != "value":
        return step.word
    if secret or step.node.get("s"):
        return "'" + "*" * 16 + "'"
    return _quote(step.word)


def _curly_value(v: str) -> str:
    return v if _CURLY_SAFE_RE.fullmatch(v) else f'"{v}"'


# ---- to the shared model -------------------------------------------------


# NICs every simulated VyOS has, linked or not, like the GNS3 VyOS template.
NIC_COUNT = 4


def ethernets(linked: list[str]) -> list[str]:
    """A Device's ethernet interfaces: its NICs, plus any higher-numbered
    one its Links name."""
    names = {f"eth{i}" for i in range(NIC_COUNT)} | {n for n in linked if _ETH_RE.fullmatch(n)}
    return sorted(names, key=_natural)


def to_state(tree: ConfigTree, linked: list[str]) -> DeviceState:
    """The vendor-neutral state a VyOS configuration describes. `linked` are
    the interface names the Device's Links use. Paths the Simulator doesn't
    give behaviour to are ignored."""
    tree = tree.simulated_view()
    ifaces: dict[str, Iface] = {}
    for name in ethernets(linked):
        base = ("interfaces", "ethernet", name)
        ifaces[name] = Iface(
            name=name,
            addresses=[ipaddress.IPv4Interface(a) for a in tree.values(base + ("address",))],
            admin_up=not tree.has(base + ("disable",)),
            description=tree.value(base + ("description",)) or "",
            mtu=int(tree.value(base + ("mtu",)) or 1500),
        )
    lo = ("interfaces", "loopback", "lo")
    ifaces["lo"] = Iface(
        name="lo",
        addresses=[ipaddress.IPv4Interface("127.0.0.1/8")]
        + [ipaddress.IPv4Interface(a) for a in tree.values(lo + ("address",))],
        description=tree.value(lo + ("description",)) or "",
        loopback=True,
    )
    routes: list[StaticRoute] = []
    base = ("protocols", "static", "route")
    for prefix in tree.values(base):
        net = ipaddress.IPv4Network(prefix)
        for nh in tree.values(base + (prefix, "next-hop")):
            routes.append(StaticRoute(net, next_hop=ipaddress.IPv4Address(nh)))
        for ifname in tree.values(base + (prefix, "interface")):
            routes.append(StaticRoute(net, iface=ifname))
        if tree.has(base + (prefix, "blackhole")):
            routes.append(StaticRoute(net, blackhole=True))
    return DeviceState(
        hostname=tree.value(("system", "host-name")) or "vyos",
        interfaces=ifaces,
        static_routes=routes,
        ospf=to_ospf(tree, ifaces),
    )


def missing_interfaces(tree: ConfigTree, linked: list[str]) -> list[str]:
    """Ethernet interfaces the configuration names that the Device lacks."""
    have = ethernets(linked)
    return [n for n in tree.values(("interfaces", "ethernet")) if n not in have]


# OSPF's schema lives in its own module, which builds on this one.
from .vyos_ospf import OSPF_SCHEMA, to_ospf  # noqa: E402

SCHEMA.extend(OSPF_SCHEMA)
_SCHEMA_INDEX = _build_schema_index(SCHEMA)
