"""What a GNS3 node is: its OS (vendor), canvas kind, and run state.

Pure functions over GNS3's node and template JSON; no server calls.
"""

from __future__ import annotations

import re
from typing import Any, Optional


class Gns3Error(Exception):
    """A GNS3 request failed in a way worth showing to the user verbatim."""


# Built-in GNS3 appliances that are drawn on the canvas but have no CLI. GNS3
# keeps them always running (see node_status).
UNMANAGED_NODE_TYPES = {
    "ethernet_switch",
    "ethernet_hub",
    "frame_relay_switch",
    "atm_switch",
    "cloud",
    "nat",
}


def node_status(node: dict[str, Any]) -> Optional[str]:
    """GNS3's run state for a node, with "always_on" for built-ins.

    GNS3 reports the built-ins above as "started" though they can't be
    stopped (its controller calls them always running, and closing a project
    leaves them be), so they mustn't count as running nodes.
    """
    status = node.get("status")
    if status == "started" and node.get("node_type") in UNMANAGED_NODE_TYPES:
        return "always_on"
    return status


# node_type alone settles the OS for these.
NODE_TYPE_VENDOR = {
    "dynamips": "cisco_ios",
    "iou": "cisco_ios",
    "vpcs": "vpcs",
}

# Ordered: the first match wins, so more specific patterns come first (e.g.
# csr1000v must be tested before a bare "ios").
IMAGE_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(p), v)
    for p, v in [
        (r"csr1000v|cat8000v|c8000v|cat9kv|c9kv|ios-?xe", "cisco_xe"),
        (r"xrv|xrd|ios-?xr", "cisco_xr"),
        (r"nx-?os|n9kv|n7kv|nexus", "cisco_nxos"),
        (r"asav", "cisco_asa"),
        (r"vios|iosv|iol|c7200|c3725|c3745|c2691|c3600|c2600|\bios\b", "cisco_ios"),
        (r"veos|ceos|arista|aboot", "arista_eos"),
        (r"vmx|vqfx|vsrx|vjunos|junos|juniper|vptx|\bvrr\b", "juniper_junos"),
        (r"\bchr\b|chr-|mikrotik|routeros", "mikrotik_routeros"),
        (r"vyos", "vyos"),
        (r"huawei|ne40|ce12800|usg6000|\bvrp\b", "huawei_vrp"),
        (
            r"ubuntu|debian|alpine|centos|rocky|alma|fedora|linux|kali|tinycore"
            r"|network-?multitool|toolbox|frr|openwrt|webterm",
            "linux",
        ),
    ]
]


def _image_haystack(node: dict[str, Any], template: Optional[dict[str, Any]]) -> str:
    props = node.get("properties") or {}
    parts: list[str] = []
    for key in (
        "hda_disk_image",
        "hdb_disk_image",
        "cdrom_image",
        "image",
        "path",
        "platform",
        "vmname",
        "linked_clone",
    ):
        v = props.get(key)
        if isinstance(v, str):
            parts.append(v)
    if template:
        for key in ("name", "hda_disk_image", "cdrom_image", "image", "path", "default_name_format"):
            v = template.get(key)
            if isinstance(v, str):
                parts.append(v)
    parts.append(node.get("symbol") or "")
    return " ".join(parts).lower()


def detect_vendor(
    node: dict[str, Any],
    template: Optional[dict[str, Any]] = None,
    overrides: Optional[dict[str, str]] = None,
) -> tuple[Optional[str], str]:
    """Guess the OpenNetOps vendor id for a GNS3 node.

    Returns ``(vendor, reason)``; vendor is None when the node has no CLI
    (switches, clouds, …) or nothing matched. ``overrides`` maps a GNS3
    template_id to a vendor the user picked earlier, and wins over everything.
    """
    node_type = node.get("node_type") or ""
    template_id = node.get("template_id")
    if overrides and template_id and overrides.get(template_id):
        return overrides[template_id], "remembered choice for this template"
    if node_type in UNMANAGED_NODE_TYPES:
        return None, f"GNS3 built-in {node_type} has no CLI"
    if node_type in NODE_TYPE_VENDOR:
        return NODE_TYPE_VENDOR[node_type], f"GNS3 node type {node_type}"
    hay = _image_haystack(node, template)
    for pattern, vendor in IMAGE_RULES:
        m = pattern.search(hay)
        if m:
            return vendor, f"matched '{m.group(0)}' in image/template name"
    return None, "could not recognise the OS from the image or template name"


# Every Kind named here must be in app/src/lib/kinds.ts (kinds.test.ts checks).
_DIRECT_KINDS = {
    "ethernet_switch": "switch",
    "ethernet_hub": "hub",
    "cloud": "cloud",
    "nat": "nat",
    "vpcs": "computer",
    "frame_relay_switch": "switch",
    "atm_switch": "switch",
}
_CATEGORY_KINDS = {
    "router": "router",
    "switch": "switch",
    "guest": "computer",
    "firewall": "firewall",
}


def kind_for(node: dict[str, Any], template: Optional[dict[str, Any]]) -> str:
    """The canvas kind (symbol) for a GNS3 node."""
    node_type = node.get("node_type") or ""
    if node_type in _DIRECT_KINDS:
        return _DIRECT_KINDS[node_type]
    symbol = (node.get("symbol") or "").lower()
    if "multilayer" in symbol:
        return "multilayer_switch"
    if "asa" in symbol:
        return "asa"
    if "firewall" in symbol:
        return "firewall"
    if "switch" in symbol:
        return "switch"
    if "router" in symbol:
        return "router"
    if "server" in symbol:
        return "server"
    if "laptop" in symbol:
        return "laptop"
    if "phone" in symbol:
        return "ip_phone"
    if "printer" in symbol:
        return "printer"
    if any(k in symbol for k in ("client", "computer", "pc", "host", "guest")):
        return "computer"
    category = (template or {}).get("category")
    return _CATEGORY_KINDS.get(category or "", "router")
