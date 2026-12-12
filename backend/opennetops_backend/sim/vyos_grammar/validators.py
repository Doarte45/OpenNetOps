# SPDX-License-Identifier: GPL-2.0-or-later
# Derived from vyos-1x (https://github.com/vyos/vyos-1x),
# Copyright VyOS maintainers and contributors. See NOTICE.md.
"""VyOS's value validators (/usr/libexec/vyos/validators/*), ported: the
same verdict and the same message for a value, as `validate-value` runs them.
Checked against real output in tests/fixtures/vyos-validators-real.json.

The ipaddrcheck family and `numeric`/`url` (C and OCaml in VyOS) live in
native.py. The Python and shell ones here follow vyos-1x's src/validators at
the pinned commit.

Validators that look at the router itself (files, kernel modules, wireless
hardware) are not ported: they accept every value (UNPORTED).
"""

from __future__ import annotations

import base64
import binascii
import ipaddress
import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Optional

from .native import NATIVE, OK, Check, Result, _fail

UNPORTED = {"file-path", "script", "sysctl", "watchdog-module", "wireless-phy"}


@lru_cache(maxsize=1)
def _lists() -> dict:
    """/etc/services, time zones and ddclient protocols from the lab image."""
    return json.loads((Path(__file__).with_name("system.json")).read_text())


# ---- vyos-1x Python and shell validators ---------------------------------


def _argparse_option(v: str) -> bool:
    """argparse takes a value starting with "-" (not a negative number) as
    an option and stops with a usage error."""
    return v.startswith("-") and not re.fullmatch(r"-\d+|-\d*\.\d+", v)


def _base64(arg: str, v: str) -> Result:
    if _argparse_option(v):
        return _fail("usage: base64")
    try:
        decoded = base64.b64decode(v)
    except (binascii.Error, ValueError):
        return _fail()
    m = re.search(r"--decoded-len\s+(\d+)", arg)
    return OK if not m or len(decoded) == int(m.group(1)) else _fail()


def _is_ipv4(v: str) -> bool:
    """vyos.template.is_ipv4: an IPv4 address or interface."""
    try:
        return ipaddress.ip_interface(v).version == 4
    except ValueError:
        return False


def _int(v: str) -> Optional[int]:
    try:
        return int(v)
    except ValueError:
        return None


def _community(parts: int, maxes: tuple[int, ...]) -> Check:
    def check(arg: str, v: str) -> Result:
        if _argparse_option(v):
            return _fail("usage: community")
        values = v.split(":")
        nums = [_int(x) for x in values]
        if len(values) == parts and all(n is not None and 0 <= n <= m for n, m in zip(nums, maxes, strict=True)):
            return OK
        return _fail("Invalid community format")

    return check


def _extended_community(arg: str, v: str) -> Result:
    if _argparse_option(v):
        return _fail("usage: community")
    for community in v.split():
        if community.count(":") != 1:
            return _fail("Invalid community format")
        left, right = community.split(":")
        r = _int(right)
        if r is None:
            return _fail("Invalid community format")
        if _is_ipv4(left) and 0 <= r <= 65535:
            continue
        n = _int(left)
        if n is None or not (0 <= n <= 65535 and 0 <= r <= 4294967295):
            return _fail("Invalid community format")
    return OK


def _large_community_list(arg: str, v: str) -> Result:
    allowed = set("0123456789.+*?^$()[]{}|\\:-_ ")
    if len(v.split(":")) < 3 or not set(v) <= allowed:
        return _fail()
    try:
        re.compile(v)
    except re.error:
        return _fail()
    return OK


def _rd_rt(arg: str, v: str) -> Result:
    if not v or _argparse_option(v):
        return _fail("usage: bgp-rd-rt")

    def valid(rt: str) -> bool:
        parts = rt.split(":")
        return len(parts) == 2 and (_is_ipv4(parts[0]) or parts[0].isdigit()) and parts[1].isdigit()

    rts = v.split(" ") if "multi" in arg else [v]
    return OK if all(valid(rt) for rt in rts) else _fail()


def _cpu(arg: str, v: str) -> Result:
    if not re.fullmatch(r"(\d{1,3}(-\d{1,3})?)(,(\d{1,3}(-\d{1,3})?))*", v):
        return _fail()
    flat: list[int] = []
    for part in v.split(","):
        if "-" in part:
            start, end = map(int, part.split("-"))
            if start > end or end > 511:
                return _fail()
            flat.extend(range(start, end + 1))
        elif int(part) > 511:
            return _fail()
        else:
            flat.append(int(part))
    return OK if all(b > a for a, b in zip(flat, flat[1:], strict=False)) else _fail()


_PROTOCOLS = (
    r"!?\b(all|ip|hopopt|icmp|igmp|ggp|ipencap|st|tcp|egp|igp|pup|udp|tcp_udp|hmp|xns-idp|rdp|iso-tp4|dccp|"
    r"xtp|ddp|idpr-cmtp|ipv6|ipv6-route|ipv6-frag|idrp|rsvp|gre|esp|ah|skip|ipv6-icmp|icmpv6|ipv6-nonxt|"
    r"ipv6-opts|rspf|vmtp|eigrp|ospf|ax.25|ipip|etherip|encap|99|pim|ipcomp|vrrp|l2tp|isis|sctp|fc|"
    r"mobility-header|udplite|mpls-in-ip|manet|hip|shim6|wesp|rohc)\b"
)
_ETHERTYPES = r"!?\b(all|ip|ipv6|ipx|802.1Q|802_2|802_3|aarp|aoe|arp|atalk|dec|lat|localtalk|rarp|snap|x25)\b"


def _ip_protocol(arg: str, v: str) -> Result:
    n = _int(v)
    if (n is not None and 0 <= n < 256) or re.match(_PROTOCOLS, v):
        return OK
    return _fail(f"Error: {v} is not a valid IP protocol")


def _ether_type(arg: str, v: str) -> Result:
    n = _int(v)
    if (n is not None and 1 <= n < 65536) or re.match(_ETHERTYPES, v):
        return OK
    return _fail(f"Error: {v} is not a valid ether type or protocol.")


def _services(aliases: bool) -> set[str]:
    names: set[str] = set()
    for entry in _lists()["services"]:
        names.add(entry[0])
        if aliases:
            names.update(entry[1:])
    return names


def _port_range(arg: str, v: str) -> Result:
    m = re.fullmatch(r"([0-9]{1,5})-([0-9]{1,5})", v)
    if m:
        lo, hi = int(m.group(1)), int(m.group(2))
        if not (1 <= lo < 65536 and 1 <= hi < 65536) or lo > hi:
            return _fail(f"Error: {v} is not a valid port or port range")
    elif v.isnumeric() and not 1 <= int(v) < 65536:
        return _fail(f"Error: {v} is not a valid port or port range")
    elif not v.isnumeric() and v not in _services(False):
        return _fail(f"Error: {v} is not a valid service name")
    return OK


def _port_multi(arg: str, v: str) -> Result:
    for port in v.split(","):
        if port[:1] == "!":
            port = port[1:]
        m = re.match(r"^[0-9]{1,5}-[0-9]{1,5}$", port)
        if m:
            lo, hi = map(int, port.split("-"))
            if not (1 <= lo < 65536 and 1 <= hi < 65536) or lo > hi:
                return _fail(f"Error: {port} is not a valid port range")
        elif port.isnumeric():
            if not 1 <= int(port) < 65536:
                return _fail(f"Error: {port} is not a valid port")
        elif port not in _services(True):
            return _fail(f"Error: {port} is not a valid service name")
    return OK


def _psk(arg: str, v: str) -> Result:
    try:
        ok = len(bytes.fromhex(v)) >= 16
    except ValueError:
        ok = False
    return OK if ok else _fail(f"Error: {v} is not valid psk secret.")


_VRF_RESERVED = re.compile(
    r"^(?!(bond|br|dum|eth|lan|eno|ens|enp|enx|gnv|ipoe|l2tp|l2tpeth|       vtun|ppp|pppoe|peth|tun|vti|vxlan|"
    r"wg|wlan|wwan|\d)\d*(\.\d+)?(v.+)?).*$"
)


def _vrf(arg: str, v: str) -> Result:
    return OK if 1 <= len(v) < 16 and v != "lo" and _VRF_RESERVED.match(v) else _fail()


def _timezone(arg: str, v: str) -> Result:
    if _argparse_option(v):
        return _fail("usage: timezone")
    return OK if v in _lists()["timezones"] else _fail("the timezone can't be found in the timezone list")


def _ethernet_interface(arg: str, v: str) -> Result:
    if re.fullmatch(r"(lan|eth|eno|ens|enp|enx)[0-9]+", v):
        return OK
    return _fail(f"Error: {v} is not an ethernet interface")


def _ddclient(arg: str, v: str) -> Result:
    words = [p for p in _lists()["ddclient_protocols"] if p not in ("cloudns", "porkbun")]
    if v and any(re.search(rf"(?<![\w]){re.escape(v)}(?![\w])", w) for w in words):
        return OK
    return _fail(f"Error: {v} is not a valid protocol, please choose from the supported list of protocols")


def _regex(pattern: str) -> Check:
    rx = re.compile(pattern)
    return lambda arg, v: OK if rx.fullmatch(v) else _fail()


def _exclude(inner: Check) -> Check:
    def check(arg: str, v: str) -> Result:
        return inner(arg, v[1:]) if v[:1] == "!" else _fail()

    return check


CHECKS: dict[str, Check] = dict(NATIVE)
CHECKS.update({
    "base64": _base64,
    "bgp-regular-community": _community(2, (65535, 65535)),
    "bgp-large-community": _community(3, (4294967295,) * 3),
    "bgp-extended-community": _extended_community,
    "bgp-large-community-list": _large_community_list,
    "bgp-rd-rt": _rd_rt,
    "cpu": _cpu,
    "ip-protocol": _ip_protocol,
    "ether-type": _ether_type,
    "port-range": _port_range,
    "port-multi": _port_multi,
    "psk-secret": _psk,
    "vrf-name": _vrf,
    "timezone": _timezone,
    "ethernet-interface": _ethernet_interface,
    "ddclient-protocol": _ddclient,
    "fqdn": _regex(r"[A-Za-z0-9][-.A-Za-z0-9]*"),
    "mac-address": _regex(r"([0-9A-Fa-f]{2}:){5}([0-9A-Fa-f]{2})"),
    "mac-address-exclude": _regex(r"!([0-9A-Fa-f]{2}:){5}([0-9A-Fa-f]{2})"),
})
for _name in ("ipv4-address", "ipv6-address", "ipv4-prefix", "ipv6-prefix", "ipv4-range", "ipv6-range",
              "port-range"):
    CHECKS[f"{_name}-exclude"] = _exclude(CHECKS[_name])
CHECKS["ipv6-exclude"] = _exclude(CHECKS["ipv6"])


def run(name: str, arg: str, value: str) -> Result:
    """(accepted, message) for one validator run."""
    check = CHECKS.get(name)
    return check(arg, value) if check else OK
