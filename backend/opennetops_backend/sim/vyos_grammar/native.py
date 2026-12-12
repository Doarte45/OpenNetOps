# SPDX-License-Identifier: GPL-2.0-or-later
# Derived from vyos-1x (https://github.com/vyos/vyos-1x),
# Copyright VyOS maintainers and contributors. See NOTICE.md.
"""VyOS validators that are C or OCaml programs on the router (ipaddrcheck,
vyos-utils' numeric and url), reimplemented from their observed behaviour,
quirks included: an argument starting with "-" is taken as an option, so
ipaddrcheck passes it. See validators.py.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Callable, Optional

Result = tuple[bool, str]
OK: Result = (True, "")
Check = Callable[[str, str], Result]


def _fail(msg: str = "") -> Result:
    return False, msg


# ---- ipaddrcheck ---------------------------------------------------------

_DOTTED = re.compile(r"\d{1,3}(\.\d{1,3}){3}")
_INT = re.compile(r"\d+")


def _v4(v: str) -> Optional[ipaddress.IPv4Address]:
    if not _DOTTED.fullmatch(v):
        return None
    try:
        return ipaddress.IPv4Address(v)
    except ValueError:
        return None


def _int32(v: str) -> bool:
    """ipaddrcheck (libcidr) also reads a bare decimal as an address."""
    return bool(_INT.fullmatch(v)) and int(v) < 2**32


def _v6(v: str) -> Optional[ipaddress.IPv6Address]:
    if ":" not in v:
        return None
    try:
        return ipaddress.IPv6Address(v)
    except ValueError:
        return None


def _cidr4(v: str) -> Optional[ipaddress.IPv4Interface]:
    addr, sep, plen = v.partition("/")
    if not sep or _v4(addr) is None or not _INT.fullmatch(plen) or int(plen) > 32:
        return None
    return ipaddress.IPv4Interface(v)


def _cidr6(v: str) -> Optional[ipaddress.IPv6Interface]:
    addr, sep, plen = v.partition("/")
    if not sep or _v6(addr) is None or not _INT.fullmatch(plen) or int(plen) > 128:
        return None
    return ipaddress.IPv6Interface(v)


def _net(i: Optional[ipaddress.IPv4Interface | ipaddress.IPv6Interface]) -> bool:
    return i is not None and i.ip == i.network.network_address


def _host4(v: str) -> bool:
    i = _cidr4(v)
    return i is not None and (i.ip != i.network.network_address or i.network.prefixlen == 32)


IPADDRCHECK: dict[str, tuple[Callable[[str], bool], str]] = {
    "ipv4-address": (lambda v: _v4(v) is not None, "is not a valid IPv4 address"),
    "ipv6-address": (lambda v: _v6(v) is not None or _int32(v), "is not a valid IPv6 address"),
    "ip-address": (lambda v: _v4(v) is not None or _v6(v) is not None or _int32(v), "is not a valid IP address"),
    "ipv4": (lambda v: _v4(v) is not None or _cidr4(v) is not None or _int32(v), "is not IPv4"),
    "ipv6": (lambda v: _v6(v) is not None or _cidr6(v) is not None, "is not IPv6"),
    "ipv4-prefix": (lambda v: _net(_cidr4(v)), "is not a valid IPv4 prefix"),
    "ipv6-prefix": (lambda v: _net(_cidr6(v)), "is not a valid IPv6 prefix"),
    "ip-prefix": (lambda v: _net(_cidr4(v)) or _net(_cidr6(v)), "is not a valid IP prefix"),
    "ipv4-host": (_host4, "is not a valid IPv4 host"),
    "ipv6-host": (lambda v: _cidr6(v) is not None, "is not a valid IPv6 host"),
    "ip-host": (lambda v: _host4(v) or _cidr6(v) is not None, "is not a valid IP host"),
    "ip-cidr": (lambda v: _cidr4(v) is not None or _cidr6(v) is not None, "is not a valid IP CIDR"),
    "interface-address": (lambda v: _host4(v) or _cidr6(v) is not None, "is not a valid network interface address"),
    "ipv4-multicast": (lambda v: bool((a := _v4(v)) and a.is_multicast), "is not a valid IPv4 multicast address"),
    "ipv6-multicast": (lambda v: bool((a := _v6(v)) and a.is_multicast), "is not a valid IPv6 multicast address"),
}


def _ipaddrcheck(name: str) -> Check:
    test, what = IPADDRCHECK[name]

    def check(arg: str, v: str) -> Result:
        # ipaddrcheck takes a value starting with "-" as an option.
        return OK if v.startswith("-") or test(v) else _fail(f"Error: {v} {what}")

    return check


def _range(family: str) -> Check:
    single = _v4 if family == "4" else (lambda v: _v6(v) or (ipaddress.IPv6Address(int(v)) if _int32(v) else None))
    chars = r"[0-9.]+" if family == "4" else r"[0-9A-Fa-f:]+"

    def check(arg: str, v: str) -> Result:
        if v.startswith("-"):
            return OK
        parts = v.split("-")
        why = ""
        if len(parts) != 2 or not all(re.fullmatch(chars, p) for p in parts):
            why = f"Malformed range {v}: must be a pair of hyphen-separated IPv{family} addresses"
        else:
            lo, hi = single(parts[0]), single(parts[1])
            bad = parts[0] if lo is None else parts[1] if hi is None else None
            if bad is not None:
                why = f"Malformed range {v}: {bad} is not a valid IPv{family} address"
            elif int(lo) > int(hi):  # type: ignore[arg-type]
                why = f"Malformed IPv{family} range {v}: its first address is greater than the last"
        return OK if not why else _fail(f"{why}\nError: {v} is not a valid IPv{family} address range")

    return check


def _range_mask(arg: str, v: str) -> Result:
    m = re.search(r"-m\s+(\d+)", arg)
    mask = m.group(1) if m else ""
    if v.startswith("-"):
        return OK  # ipaddrcheck takes it as an option
    parts = [_v4(p) for p in v.split("-")]
    if "-" in v and mask and len(parts) == 2 and all(parts) and _range("4")("", v)[0]:
        lo, hi = (int(p) for p in parts)  # type: ignore[arg-type]
        if lo >> (32 - int(mask)) == hi >> (32 - int(mask)):
            return OK
    # The script's `error_exit ${range} ${mask}` is unquoted: the shell
    # splits the value into words, which become its $1 and $2.
    words = v.split() + [mask]
    first, second = words[0], (words[1] if len(words) > 1 else "")
    return _fail(f"Error: {first} is not a valid IPv4 address range or these IPs are not under /{second}")


def _srv6(arg: str, v: str) -> Result:
    for part in v.split("/"):
        if part and not (part.startswith("-") or _v6(part) or _int32(part)):
            return _fail(f"Error: {v} is not a valid IPv6 address")
    return OK


def _link_local(arg: str, v: str) -> Result:
    a = _v6(v)
    return OK if a is not None and a.is_link_local else _fail()


def _eui64(arg: str, v: str) -> Result:
    return OK if v.split("/")[1:2] == ["64"] else _fail()


# ---- numeric (vyos-utils) ------------------------------------------------

_NUM = re.compile(r"\d+")
_FLOAT = re.compile(r"\d+(\.\d+)?")
_RANGE = re.compile(r"(\d+)-(\d+)")


def numeric(arg: str, v: str) -> Result:
    args = arg.split()
    floats, relative, allow_range = "--float" in args, "--relative" in args, "--allow-range" in args
    ranges = []
    for i, a in enumerate(args):
        if a == "--range" and i + 1 < len(args):
            lo, _, hi = args[i + 1].partition("-")
            ranges.append((float(lo), float(hi)))

    def in_ranges(n: float) -> bool:
        return not ranges or any(lo <= n <= hi for lo, hi in ranges)

    if relative:
        if _RANGE.fullmatch(v):
            return _fail("increment/decrement does not apply to a range value")
        if v[:1] not in ("+", "-") or not _NUM.fullmatch(v[1:]):
            return _fail("Value is not a relative increment/decrement")
        return OK
    if v.startswith("-"):
        return _fail(f"{USAGE_PREFIX}numeric: unknown option '{v}'.")
    m = _RANGE.fullmatch(v)
    if m:
        if not allow_range:
            return _fail("Value must be a number, not a range")
        if not (in_ranges(int(m.group(1))) and in_ranges(int(m.group(2)))):
            return _fail("Range is not in any of allowed ranges")
        return OK
    if not (_FLOAT if floats else _NUM).fullmatch(v):
        kind = "integer number" if _FLOAT.fullmatch(v) else "number"
        return _fail(f"'{v}' is not a valid {kind}")
    n = float(v)
    if "--positive" in args and n <= 0:
        return _fail("Number should be positive")
    if "--non-negative" in args and n < 0:
        return _fail("Number should be non-negative")
    if not in_ranges(n):
        return _fail("Number is not in any of allowed ranges")
    return OK


USAGE_PREFIX = "/usr/libexec/vyos/validators/"


def _last_word(v: str) -> str:
    """These wrappers pass the value unquoted: the shell splits it into
    words and numeric checks the last one."""
    words = v.split()
    return words[-1] if words else v


def _numeric_exclude(arg: str, v: str) -> Result:
    v = _last_word(v)
    return numeric(arg, v[1:] if v.startswith("!") else v)


def _as_number_list(arg: str, v: str) -> Result:
    return numeric("--range 1-4294967294", _last_word(v))


# ---- url (vyos-utils) ----------------------------------------------------

FILE_TRANSPORTS = ("http", "https", "ftp", "ftps", "sftp", "scp", "tftp")


def _url(arg: str, v: str) -> Result:
    if v.startswith("-"):
        return _fail(f"{USAGE_PREFIX}url: unknown option '{v}'.")
    allowed = re.findall(r"--scheme\s+(\S+)", arg)
    if "--file-transport" in arg:
        allowed += list(FILE_TRANSPORTS)
    m = re.match(r"([A-Za-z0-9+.\-]+):", v)
    if not m:
        return _fail(f'"{v}" is not a valid URL')
    if allowed and m.group(1) not in allowed:
        return _fail(f'URL scheme "{m.group(1)}:" is not allowed')
    rest = v[m.end():]
    return OK if rest.startswith("//") and len(rest) > 2 else _fail(f'"{v}" is not a valid URL')


NATIVE: dict[str, Check] = {name: _ipaddrcheck(name) for name in IPADDRCHECK}
NATIVE.update({
    "ipv4-range": _range("4"),
    "ipv6-range": _range("6"),
    "ipv4-range-mask": _range_mask,
    "ipv6-srv6-segments": _srv6,
    "ipv6-link-local": _link_local,
    "ipv6-eui64-prefix": _eui64,
    "numeric": numeric,
    "numeric-exclude": _numeric_exclude,
    "as-number-list": _as_number_list,
    "url": _url,
})
