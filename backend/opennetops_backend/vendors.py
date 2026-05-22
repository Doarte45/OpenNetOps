"""Mapping from our short vendor identifiers to netmiko device_type strings.

We keep our own short ids in the .onops file (`netops.vendor`) so the schema
isn't bound to netmiko's exact spelling. The map below is the contract the UI
dropdown is populated from.
"""

from __future__ import annotations

VENDOR_TO_DEVICE_TYPE: dict[str, str] = {
    # Simulated device for offline development / demos — never reaches netmiko.
    "fake": "fake",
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
}


def device_type_for(vendor: str) -> str:
    try:
        return VENDOR_TO_DEVICE_TYPE[vendor]
    except KeyError as e:
        raise ValueError(
            f"unknown vendor '{vendor}'. supported: {sorted(VENDOR_TO_DEVICE_TYPE)}"
        ) from e


def supported_vendors() -> list[str]:
    return sorted(VENDOR_TO_DEVICE_TYPE.keys())
