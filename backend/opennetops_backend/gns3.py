"""GNS3 server integration.

Talks to a GNS3 controller's REST API (v2) to list projects and convert one
into an `.onops` document the renderer can load directly. Each node with a
telnet console gets a `netops` block that points the executor at that console
(`transport: "console"`), with a vendor guessed from the node type, template
and disk image — see `detect_vendor`.

Writes to the server happen only on request: opening a project (needed for
GNS3 to report live port names and run state), starting/stopping nodes, and
the node/link edits the canvas pushes for a GNS3-linked topology.
"""

from __future__ import annotations

import ipaddress
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any, Optional
from urllib.parse import quote, urlparse

import httpx

DEFAULT_TIMEOUT = httpx.Timeout(15.0, connect=5.0)

# Built-in GNS3 appliances that are drawn on the canvas but have no CLI.
UNMANAGED_NODE_TYPES = {
    "ethernet_switch",
    "ethernet_hub",
    "frame_relay_switch",
    "atm_switch",
    "cloud",
    "nat",
}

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
        (r"vmx|vqfx|vsrx|vjunos|vsrx|junos|juniper|vptx|\bvrr\b", "juniper_junos"),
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


class Gns3Error(Exception):
    """A GNS3 request failed in a way worth showing to the user verbatim."""


@dataclass(frozen=True)
class Gns3Server:
    url: str  # e.g. http://10.0.0.5:3080, no trailing slash
    username: Optional[str] = None
    password: Optional[str] = None

    @staticmethod
    def normalize_url(raw: str) -> str:
        """Accept `10.0.0.5`, `10.0.0.5:3080`, `::1`, `[::1]:3080` or a full
        http(s) URL; return `scheme://host:port` (IPv6 hosts bracketed).

        Mirrored by app/electron/gns3Url.ts — keep the two in step.
        """
        s = raw.strip().rstrip("/")
        if not s:
            raise Gns3Error("GNS3 server address is empty.")
        if "://" not in s:
            # A bare IPv6 literal (::1, fe80::1) has several colons and no
            # brackets; without them the last group would read as a port.
            if s.count(":") > 1 and not s.startswith("[") and "@" not in s:
                s = f"[{s}]"
            s = f"http://{s}"
        try:
            parsed = urlparse(s)
        except ValueError as e:  # e.g. an unclosed "[" around an IPv6 host
            raise Gns3Error(f"Not a valid GNS3 server address: {raw!r}") from e
        scheme = parsed.scheme.lower()
        if scheme not in ("http", "https"):
            raise Gns3Error(
                f"GNS3 server address must use http or https, not {parsed.scheme!r}."
            )
        try:
            host = parsed.hostname
            port = parsed.port
        except ValueError as e:
            raise Gns3Error(f"Not a valid port in GNS3 server address: {raw!r}") from e
        if not host:
            raise Gns3Error(f"Not a valid GNS3 server address: {raw!r}")
        if ":" in host:
            host = f"[{host}]"
        return f"{scheme}://{host}:{port if port is not None else 3080}"

    @property
    def host(self) -> str:
        return urlparse(self.url).hostname or ""


def _seg(value: str) -> str:
    """One URL path segment: ids come from callers (and the renderer), so a
    `/`, `..` or `?` in one must not change which endpoint is hit."""
    seg = quote(str(value), safe="")
    # quote() leaves dots alone, and a bare "." / ".." segment would be
    # resolved away by URL normalization.
    return seg.replace(".", "%2E") if seg in (".", "..") else seg


class Gns3Client:
    """Thin async wrapper over the GNS3 v2 REST API."""

    def __init__(
        self, server: Gns3Server, transport: Optional[httpx.AsyncBaseTransport] = None
    ) -> None:
        self.server = server
        auth = (
            httpx.BasicAuth(server.username, server.password or "")
            if server.username
            else None
        )
        self._client = httpx.AsyncClient(
            base_url=f"{server.url}/v2",
            auth=auth,
            timeout=DEFAULT_TIMEOUT,
            transport=transport,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _request(self, method: str, path: str, json: Any = None) -> Any:
        try:
            res = await self._client.request(method, path, json=json)
        except httpx.ConnectError as e:
            raise Gns3Error(
                f"Could not reach the GNS3 server at {self.server.url}: {e}"
            ) from e
        except httpx.TimeoutException as e:
            raise Gns3Error(f"GNS3 server at {self.server.url} timed out.") from e
        except httpx.HTTPError as e:
            raise Gns3Error(f"GNS3 request failed: {e}") from e
        if res.status_code == 401:
            raise Gns3Error("GNS3 server rejected the username or password.")
        if res.status_code >= 400:
            detail = res.text
            try:
                detail = res.json().get("message", detail)
            except Exception:
                pass
            raise Gns3Error(f"GNS3 {method} {path} failed ({res.status_code}): {detail}")
        if res.status_code == 204 or not res.content:
            return None
        return res.json()

    async def version(self) -> dict[str, Any]:
        return await self._request("GET", "/version")

    async def projects(self) -> list[dict[str, Any]]:
        return await self._request("GET", "/projects")

    async def project(self, project_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/projects/{_seg(project_id)}")

    async def open_project(self, project_id: str) -> dict[str, Any]:
        return await self._request("POST", f"/projects/{_seg(project_id)}/open", json={})

    async def close_project(self, project_id: str) -> None:
        """Close a project. GNS3 stops its running nodes when it does."""
        await self._request("POST", f"/projects/{_seg(project_id)}/close", json={})

    async def nodes(self, project_id: str) -> list[dict[str, Any]]:
        return await self._request("GET", f"/projects/{_seg(project_id)}/nodes")

    async def links(self, project_id: str) -> list[dict[str, Any]]:
        return await self._request("GET", f"/projects/{_seg(project_id)}/links")

    async def drawings(self, project_id: str) -> list[dict[str, Any]]:
        return await self._request("GET", f"/projects/{_seg(project_id)}/drawings")

    async def templates(self) -> list[dict[str, Any]]:
        return await self._request("GET", "/templates")

    async def node_action(self, project_id: str, node_id: str, action: str) -> Any:
        if action not in ("start", "stop", "reload"):
            raise Gns3Error(f"unsupported node action: {action}")
        return await self._request(
            "POST", f"/projects/{_seg(project_id)}/nodes/{_seg(node_id)}/{_seg(action)}", json={}
        )

    async def node(self, project_id: str, node_id: str) -> dict[str, Any]:
        return await self._request("GET", f"/projects/{_seg(project_id)}/nodes/{_seg(node_id)}")

    async def create_node_from_template(
        self, project_id: str, template_id: str, x: int, y: int
    ) -> dict[str, Any]:
        return await self._request(
            "POST",
            f"/projects/{_seg(project_id)}/templates/{_seg(template_id)}",
            json={"x": x, "y": y, "compute_id": "local"},
        )

    async def update_node(self, project_id: str, node_id: str, body: dict[str, Any]) -> dict[str, Any]:
        return await self._request("PUT", f"/projects/{_seg(project_id)}/nodes/{_seg(node_id)}", json=body)

    async def delete_node(self, project_id: str, node_id: str) -> None:
        await self._request("DELETE", f"/projects/{_seg(project_id)}/nodes/{_seg(node_id)}")

    async def create_link(self, project_id: str, ends: list[dict[str, Any]]) -> dict[str, Any]:
        return await self._request("POST", f"/projects/{_seg(project_id)}/links", json={"nodes": ends})

    async def delete_link(self, project_id: str, link_id: str) -> None:
        await self._request("DELETE", f"/projects/{_seg(project_id)}/links/{_seg(link_id)}")

    async def project_action(self, project_id: str, action: str) -> Any:
        """Start, stop or reload every node in the project."""
        if action not in ("start", "stop", "reload"):
            raise Gns3Error(f"unsupported project action: {action}")
        return await self._request(
            "POST", f"/projects/{_seg(project_id)}/nodes/{_seg(action)}", json={}
        )


# ---- conversion ------------------------------------------------------------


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


def _kind_for(node: dict[str, Any], template: Optional[dict[str, Any]]) -> str:
    node_type = node.get("node_type") or ""
    direct = {
        "ethernet_switch": "switch",
        "ethernet_hub": "hub",
        "cloud": "cloud",
        "nat": "nat",
        "vpcs": "vpcs",
        "frame_relay_switch": "switch",
        "atm_switch": "switch",
    }
    if node_type in direct:
        return direct[node_type]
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
    if any(k in symbol for k in ("client", "computer", "pc", "server", "host", "guest", "laptop")):
        return "computer"
    category = (template or {}).get("category")
    return {
        "router": "router",
        "switch": "switch",
        "guest": "computer",
        "firewall": "firewall",
    }.get(category or "", "router")


_FORMAT_RE = re.compile(r"\{(\w*)\}")


def _format_port_name(fmt: str, index: int, segment_size: int = 0) -> str:
    """Render a GNS3 port_name_format ("eth{0}", "ether{port1}", "Gi{segment0}/{port0}")."""

    def sub(m: re.Match[str]) -> str:
        key = m.group(1) or "0"
        if segment_size > 0:
            segment, port = divmod(index, segment_size)
        else:
            segment, port = 0, index
        return str(
            {
                "0": index,
                "1": index + 1,
                "port0": port,
                "port1": port + 1,
                "segment0": segment,
                "segment1": segment + 1,
            }.get(key, index)
        )

    try:
        return _FORMAT_RE.sub(sub, fmt)
    except Exception:
        return f"eth{index}"


def _interface_name(node: Optional[dict[str, Any]], end: dict[str, Any]) -> Optional[str]:
    adapter = end.get("adapter_number", 0) or 0
    port = end.get("port_number", 0) or 0
    if node:
        for p in node.get("ports") or []:
            if p.get("adapter_number") == adapter and p.get("port_number") == port:
                if p.get("name"):
                    return p["name"]
    label = (end.get("label") or {}).get("text")
    if isinstance(label, str) and label.strip():
        return label.strip()
    if not node:
        return None
    index = adapter if adapter or not port else port
    if index == 0 and node.get("first_port_name"):
        return node["first_port_name"]
    fmt = node.get("port_name_format")
    if fmt:
        return _format_port_name(fmt, index, node.get("port_segment_size") or 0)
    return None


def _console_host(node: dict[str, Any], server: Gns3Server) -> str:
    """GNS3 reports the compute's bind address (often 0.0.0.0 or 127.0.0.1),
    which is meaningless from our side; fall back to the server we talked to."""
    raw = (node.get("console_host") or "").strip()
    if not raw:
        return server.host
    try:
        ip = ipaddress.ip_address(raw)
        if ip.is_unspecified or ip.is_loopback:
            return server.host
    except ValueError:
        if raw in ("localhost",):
            return server.host
    return raw


# Canvas devices occupy a 64px square (DEVICE_BOX in app/src/editor/symbols.ts);
# GNS3 positions the top-left of the node's symbol, whose size varies.
_DEVICE_BOX = 64


def _drawing_to_node(d: dict[str, Any]) -> Optional[dict[str, Any]]:
    svg = d.get("svg") or ""
    try:
        root = ET.fromstring(svg)
    except ET.ParseError:
        return None
    width = float(root.get("width") or 0) or 100
    height = float(root.get("height") or 0) or 30
    child = next(iter(root), None)
    if child is None:
        return None
    tag = child.tag.split("}")[-1]

    def num(v: Optional[str], default: float) -> float:
        try:
            return float(v) if v is not None else default
        except ValueError:
            return default

    shape: dict[str, Any]
    if tag == "rect":
        shape = {
            "kind": "rect",
            "width": width,
            "height": height,
            "fill": child.get("fill") or "#ffffff",
            "fillOpacity": num(child.get("fill-opacity"), 1.0),
            "stroke": child.get("stroke") or "#000000",
            "strokeWidth": num(child.get("stroke-width"), 2),
        }
    elif tag == "ellipse":
        shape = {
            "kind": "circle",
            "width": width,
            "height": height,
            "fill": child.get("fill") or "#ffffff",
            "fillOpacity": num(child.get("fill-opacity"), 1.0),
            "stroke": child.get("stroke") or "#000000",
            "strokeWidth": num(child.get("stroke-width"), 2),
        }
    elif tag == "text":
        text = "".join(child.itertext()).strip()
        if not text:
            return None
        shape = {
            "kind": "text",
            "width": max(width, 40),
            "height": max(height, 20),
            "text": text,
            "fontSize": num(child.get("font-size"), 12),
            "color": child.get("fill") or "#e6e6e6",
        }
    else:
        return None
    return {
        "node_id": f"gns3-drawing-{d.get('drawing_id')}",
        "name": shape.get("text", "") or tag,
        "kind": "text" if shape["kind"] == "text" else f"shape-{shape['kind']}",
        "node_type": "annotation",
        "x": d.get("x", 0),
        "y": d.get("y", 0),
        "shape": shape,
    }


def _ports(node: dict[str, Any]) -> list[dict[str, Any]]:
    """Every port the node has, in GNS3's order — the hard limit on how many
    links it can take (adapter counts can only change while it's stopped)."""
    out = []
    for p in node.get("ports") or []:
        name = p.get("name") or p.get("short_name")
        if not name:
            continue
        out.append(
            {
                "name": name,
                "adapter_number": p.get("adapter_number", 0) or 0,
                "port_number": p.get("port_number", 0) or 0,
            }
        )
    return out


def node_entry(
    n: dict[str, Any],
    template: Optional[dict[str, Any]],
    server: Gns3Server,
    project_id: Optional[str],
    vendor_overrides: Optional[dict[str, str]] = None,
) -> dict[str, Any]:
    """One GNS3 node as an `.onops` node."""
    node_type = n.get("node_type") or ""
    vendor, reason = detect_vendor(n, template, vendor_overrides)
    width = n.get("width") or _DEVICE_BOX
    height = n.get("height") or _DEVICE_BOX
    entry: dict[str, Any] = {
        "node_id": n.get("node_id"),
        "name": n.get("name") or "(unnamed)",
        "kind": _kind_for(n, template),
        "node_type": node_type,
        # Centre the 64px canvas box on GNS3's symbol box.
        "x": (n.get("x") or 0) + width / 2 - _DEVICE_BOX / 2,
        "y": (n.get("y") or 0) + height / 2 - _DEVICE_BOX / 2,
        "gns3": {
            "project_id": project_id,
            "node_id": n.get("node_id"),
            "template_id": n.get("template_id"),
            "template_name": (template or {}).get("name"),
            "status": n.get("status"),
            "vendor_reason": reason,
            "width": width,
            "height": height,
            "ports": _ports(n),
        },
    }
    has_console = n.get("console_type") == "telnet" and n.get("console")
    if node_type not in UNMANAGED_NODE_TYPES and has_console:
        entry["netops"] = {
            "vendor": vendor or "",
            "mgmt_ip": "",
            "transport": "console",
            "console_host": _console_host(n, server),
            "console_port": int(n["console"]),
            "credential_ref": "",
        }
    return entry


def template_summary(
    t: dict[str, Any], vendor_overrides: Optional[dict[str, str]] = None
) -> dict[str, Any]:
    """A template as the node picker shows it, with the OS and canvas kind a
    node created from it would get."""
    as_node = {
        "node_type": t.get("template_type"),
        "template_id": t.get("template_id"),
        "symbol": t.get("symbol"),
        "properties": t,
    }
    vendor, reason = detect_vendor(as_node, t, vendor_overrides)
    return {
        "template_id": t.get("template_id"),
        "name": t.get("name") or "(unnamed)",
        "category": t.get("category"),
        "template_type": t.get("template_type"),
        "builtin": bool(t.get("builtin")),
        "kind": _kind_for(as_node, t),
        "vendor": vendor,
        "vendor_reason": reason,
    }


def build_document(
    project: dict[str, Any],
    nodes: list[dict[str, Any]],
    links: list[dict[str, Any]],
    drawings: list[dict[str, Any]],
    templates: list[dict[str, Any]],
    server: Gns3Server,
    vendor_overrides: Optional[dict[str, str]] = None,
) -> dict[str, Any]:
    """Convert GNS3 API objects into an `.onops` document."""
    template_by_id = {t.get("template_id"): t for t in templates}
    node_by_id = {n.get("node_id"): n for n in nodes}
    project_id = project.get("project_id")

    out_nodes: list[dict[str, Any]] = []
    # Drawings first so they render underneath devices.
    for d in drawings:
        converted = _drawing_to_node(d)
        if converted:
            out_nodes.append(converted)

    for n in nodes:
        template = template_by_id.get(n.get("template_id"))
        out_nodes.append(node_entry(n, template, server, project_id, vendor_overrides))

    out_links: list[dict[str, Any]] = []
    for link in links:
        ends = link.get("nodes") or []
        if len(ends) != 2:
            continue
        a, b = ends
        if a.get("node_id") not in node_by_id or b.get("node_id") not in node_by_id:
            continue
        entry = {
            "link_id": link.get("link_id"),
            "gns3_link_id": link.get("link_id"),
            "source": a["node_id"],
            "target": b["node_id"],
            "source_port": a.get("port_number"),
            "target_port": b.get("port_number"),
        }
        s_if = _interface_name(node_by_id.get(a["node_id"]), a)
        t_if = _interface_name(node_by_id.get(b["node_id"]), b)
        if s_if:
            entry["source_interface"] = s_if
        if t_if:
            entry["target_interface"] = t_if
        out_links.append(entry)

    return {
        "name": project.get("name") or "GNS3 project",
        "version": "0.2.0",
        "gns3": {
            "server_url": server.url,
            "project_id": project_id,
            "project_name": project.get("name"),
        },
        "topology": {"nodes": out_nodes, "links": out_links},
    }


async def fetch_document(
    client: Gns3Client,
    project_id: str,
    vendor_overrides: Optional[dict[str, str]] = None,
    open_project: bool = True,
) -> dict[str, Any]:
    """Open (if asked) and read a project, returning an `.onops` document.

    Opening matters: closed projects report neither port names nor run
    state, and nodes can't be started or reached until the project is open.
    """
    if open_project:
        project = await client.open_project(project_id)
    else:
        project = await client.project(project_id)
    nodes = await client.nodes(project_id)
    links = await client.links(project_id)
    drawings = await client.drawings(project_id)
    templates = await client.templates()
    return build_document(
        project, nodes, links, drawings, templates, client.server, vendor_overrides
    )
