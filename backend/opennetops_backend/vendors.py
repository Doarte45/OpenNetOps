"""Mapping from our short vendor identifiers to netmiko device_type strings.

We keep our own short ids in the .onops file (`netops.vendor`) so the schema
isn't bound to netmiko's exact spelling. The map below is the contract the UI
dropdown is populated from.
"""

from __future__ import annotations

VENDOR_TO_DEVICE_TYPE: dict[str, str] = {
    # Cisco
    "cisco_ios": "cisco_ios",
    "cisco_xe": "cisco_xe",
    "cisco_xr": "cisco_xr",
    "cisco_nxos": "cisco_nxos",
    "cisco_asa": "cisco_asa",
    # Arista / Juniper / others common in labs
    "arista_eos": "arista_eos",
    "juniper_junos": "juniper_junos",
    "huawei_vrp": "huawei",
    "mikrotik_routeros": "mikrotik_routeros",
    "vyos": "vyos",
    # Generic
    "linux": "linux",
    # GNS3's built-in Virtual PC. Console-only; handled by console.py's own
    # driver since netmiko has none.
    "vpcs": "vpcs",
}

# Host OSes that can be drawn but not automated yet: netmiko has no driver
# for them. They are offered in the UI, never indexed as reachable devices.
# Mirrors DIAGRAM_ONLY_VENDORS in app/src/lib/hosts.ts.
DIAGRAM_ONLY_VENDORS = {"windows"}

# Vendors that can only be reached over a console (no SSH server).
CONSOLE_ONLY_VENDORS = {"vpcs"}

# Vendors whose console can come up without a login prompt (VPCS never has
# one; a fresh Cisco IOS/IOS-XE/ASA drops straight to the CLI). Every other
# OS always asks for a username on the console, so a credential is required.
CONSOLE_LOGIN_OPTIONAL_VENDORS = {"vpcs", "cisco_ios", "cisco_xe", "cisco_asa"}

# Vendors supported by the built-in Simulator (kept here so topology/terminal
# don't need to eagerly import the full sim package on startup).
SIMULATED_VENDORS = frozenset({"vyos", "vpcs", "cisco_ios"})


def device_type_for(vendor: str) -> str:
    try:
        return VENDOR_TO_DEVICE_TYPE[vendor]
    except KeyError as e:
        raise ValueError(
            f"unknown vendor '{vendor}'. supported: {sorted(VENDOR_TO_DEVICE_TYPE)}"
        ) from e


def supported_vendors() -> list[str]:
    """Every vendor the UI may offer, automatable or not."""
    return sorted(VENDOR_TO_DEVICE_TYPE.keys() | DIAGRAM_ONLY_VENDORS)
