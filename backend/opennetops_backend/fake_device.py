"""Stateless fake device for testing the agent loop without real hardware.

A node in the topology with ``netops.vendor == "fake"`` is dispatched here
instead of to netmiko. The simulator pattern-matches common show commands and
returns plausible canned output; config-mode commands are echoed back as
"applied". Output is deterministic per (device_name, command), so the agent's
behaviour is reproducible across runs.

The fake driver does not need real credentials; the executor skips the
credential lookup when it sees this vendor.
"""

from __future__ import annotations

import re
import textwrap


def _fake_routing_table(device_name: str) -> str:
    return textwrap.dedent(
        f"""
        Codes: C - connected, S - static, O - OSPF, B - BGP
        Gateway of last resort is 10.0.0.1 to network 0.0.0.0

        C    10.0.0.0/24 is directly connected, eth0
        C    10.0.1.0/24 is directly connected, eth1
        S    192.168.0.0/16 [1/0] via 10.0.0.1
        O    172.16.0.0/16 [110/20] via 10.0.0.2, 00:14:02, eth1
        """
    ).strip() + f"\n! routes on {device_name}"


def _fake_interfaces_brief(device_name: str) -> str:
    return textwrap.dedent(
        f"""
        Interface              IP-Address      OK?    Method  Status      Protocol
        eth0                   10.0.0.{abs(hash(device_name)) % 250 + 1}     YES    manual  up          up
        eth1                   10.0.1.{abs(hash(device_name)) % 250 + 1}     YES    manual  up          up
        eth2                   unassigned      YES    manual  administratively down  down
        eth3                   unassigned      YES    manual  up          up
        """
    ).strip()


def _fake_interfaces_description(device_name: str) -> str:
    return textwrap.dedent(
        f"""
        Interface           Status         Protocol  Description
        eth0                up             up        uplink
        eth1                up             up        lan-{device_name.lower()}
        eth2                admin-down     down      reserved
        eth3                up             up        mgmt
        """
    ).strip()


def _fake_version(device_name: str) -> str:
    return textwrap.dedent(
        f"""
        FakeOS Software, Version 1.4.2
        Compiled by opennetops, Build #2057
        Uptime: 14 days, 6 hours, 42 minutes
        Hardware: FakeRouter-1000, 4 ethernet interfaces
        Hostname: {device_name}
        """
    ).strip()


def _fake_running_config(device_name: str) -> str:
    return textwrap.dedent(
        f"""
        ! running-config on {device_name}
        hostname {device_name}
        !
        interface eth0
         description uplink
         no shutdown
        !
        interface eth1
         description lan-{device_name.lower()}
         no shutdown
        !
        interface eth2
         shutdown
        !
        ip route 0.0.0.0/0 10.0.0.1
        !
        end
        """
    ).strip()


def run_show(device_name: str, command: str) -> str:
    """Match a single show command to a canned response."""
    c = command.strip().lower()
    if c.startswith(("show ver", "sh ver")):
        return _fake_version(device_name)
    if re.match(r"^(show|sh)\s+(ip\s+)?route", c):
        return _fake_routing_table(device_name)
    if re.match(r"^(show|sh)\s+ip\s+int(erface)?\s+br(ief)?$", c):
        return _fake_interfaces_brief(device_name)
    if re.match(r"^(show|sh)\s+int(erfaces?)?(\s+description)?$", c):
        return _fake_interfaces_description(device_name)
    if re.match(r"^(show|sh)\s+run(ning-config)?$", c):
        return _fake_running_config(device_name)
    if c.startswith(("show", "sh ", "get ", "display ")):
        return f"! [fake] no canned output for `{command}` on {device_name}"
    # Non-show command in show mode — surface as an error-style line.
    return f"% Invalid input detected: `{command}` is not a show command"


def apply_config(device_name: str, commands: list[str]) -> str:
    """Echo a config-mode batch back as 'applied' lines, like a transcript."""
    lines = [f"{device_name}# configure terminal"]
    for cmd in commands:
        lines.append(f"{device_name}(config)# {cmd}")
        lines.append("! applied")
    lines.append(f"{device_name}(config)# end")
    return "\n".join(lines)
