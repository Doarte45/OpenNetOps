"""GNS3 import: vendor detection, interface naming, console addressing, API."""

from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from opennetops_backend import gns3, main
from opennetops_backend.gns3 import (
    Gns3Client,
    Gns3Error,
    Gns3Server,
    build_document,
)
from opennetops_backend.gns3_nodes import detect_vendor, kind_for

SERVER = Gns3Server(url="http://10.0.0.5:3080", username="gns3", password="pw")


def qemu(name: str, image: str, **extra):
    node = {
        "node_id": f"id-{name}",
        "name": name,
        "node_type": "qemu",
        "console": 5000,
        "console_type": "telnet",
        "console_host": "0.0.0.0",
        "template_id": f"tpl-{name}",
        "properties": {"hda_disk_image": image},
        "symbol": ":/symbols/affinity/circle/blue/router.svg",
        "port_name_format": "eth{0}",
        "x": 100,
        "y": 50,
        "width": 60,
        "height": 60,
    }
    node.update(extra)
    return node


@pytest.mark.parametrize(
    "image,vendor",
    [
        ("VyOS-hda.qcow2", "vyos"),
        ("vyos-2026.02.12-rolling.iso", "vyos"),
        ("chr-7.23.7.qcow2", "mikrotik_routeros"),
        ("alpine-3.24.2-lab.qcow2", "linux"),
        ("vEOS-lab-4.36.1F.qcow2", "arista_eos"),
        ("vios-adventerprisek9-m.spa.159-3.m6.qcow2", "cisco_ios"),
        ("vios_l2-adventerprisek9-m.ssa.high_iron.qcow2", "cisco_ios"),
        ("csr1000v-universalk9.17.03.04a.qcow2", "cisco_xe"),
        ("c8000v-universalk9_8G_serial.17.09.01a.qcow2", "cisco_xe"),
        ("xrv9k-fullk9-x.vrr-7.7.1.qcow2", "cisco_xr"),
        ("nexus9300v64.10.3.1.F.qcow2", "cisco_nxos"),
        ("asav9-18-2.qcow2", "cisco_asa"),
        ("vjunos-router-23.2R1.15.qcow2", "juniper_junos"),
        ("ubuntu-22.04-server.qcow2", "linux"),
    ],
)
def test_detect_vendor_from_image(image, vendor):
    assert detect_vendor(qemu("n", image))[0] == vendor


def test_detect_vendor_node_types():
    assert detect_vendor({"node_type": "vpcs"})[0] == "vpcs"
    assert detect_vendor({"node_type": "dynamips"})[0] == "cisco_ios"
    assert detect_vendor({"node_type": "iou"})[0] == "cisco_ios"
    assert detect_vendor({"node_type": "ethernet_switch"})[0] is None
    assert detect_vendor({"node_type": "cloud"})[0] is None


def test_vpcs_is_a_computer_running_vpcs():
    node = {"node_type": "vpcs", "symbol": ":/symbols/vpcs_guest.svg"}
    assert kind_for(node, None) == "computer"
    assert detect_vendor(node)[0] == "vpcs"


def test_server_symbols_import_as_servers():
    assert kind_for({"node_type": "qemu", "symbol": ":/symbols/classic/server.svg"}, None) == "server"
    assert kind_for({"node_type": "qemu", "symbol": ":/symbols/classic/computer.svg"}, None) == "computer"
    assert kind_for({"node_type": "qemu", "symbol": ":/symbols/classic/laptop.svg"}, None) == "laptop"
    assert kind_for({"node_type": "qemu", "symbol": ":/symbols/affinity/circle/blue/phone.svg"}, None) == "ip_phone"
    assert kind_for({"node_type": "qemu", "symbol": ":/symbols/classic/printer.svg"}, None) == "printer"
    assert kind_for({"node_type": "qemu", "symbol": ""}, {"category": "guest"}) == "computer"


def test_detect_vendor_uses_template_name_and_overrides():
    node = qemu("n", "disk.qcow2")
    assert detect_vendor(node)[0] is None
    assert detect_vendor(node, {"name": "MikroTik CHR"})[0] == "mikrotik_routeros"
    assert detect_vendor(node, overrides={"tpl-n": "cisco_ios"})[0] == "cisco_ios"


def _doc():
    r1 = qemu(
        "R1",
        "VyOS-hda.qcow2",
        ports=[
            {"adapter_number": 0, "port_number": 0, "name": "eth0"},
            {"adapter_number": 1, "port_number": 0, "name": "eth1"},
        ],
    )
    # Closed-project style node: no ports list, so names come from labels or
    # port_name_format.
    r2 = qemu(
        "R2",
        "chr-7.23.7.qcow2",
        console=5002,
        console_host="192.168.1.20",
        port_name_format="ether{port1}",
    )
    sw = {
        "node_id": "id-SW",
        "name": "SW1",
        "node_type": "ethernet_switch",
        "console": 5010,
        "console_type": "none",
        "symbol": ":/symbols/ethernet_switch.svg",
        "status": "started",
        "x": 0,
        "y": 0,
        "ports": [{"adapter_number": 0, "port_number": 3, "name": "Ethernet3"}],
    }
    links = [
        {
            "link_id": "L1",
            "nodes": [
                {"node_id": "id-R1", "adapter_number": 1, "port_number": 0},
                {"node_id": "id-R2", "adapter_number": 2, "port_number": 0},
            ],
        },
        {
            "link_id": "L2",
            "nodes": [
                {"node_id": "id-R2", "adapter_number": 0, "port_number": 0, "label": {"text": "ether1"}},
                {"node_id": "id-SW", "adapter_number": 0, "port_number": 3},
            ],
        },
        {"link_id": "dangling", "nodes": [{"node_id": "id-R1"}, {"node_id": "missing"}]},
    ]
    drawings = [
        {"drawing_id": "d1", "x": 5, "y": 6, "svg": '<svg width="200" height="100"><rect width="200" height="100" fill="#ff0000" stroke="#000000" stroke-width="2"/></svg>'},
        {"drawing_id": "d2", "x": 7, "y": 8, "svg": '<svg width="80" height="20"><text font-size="12" fill="#00ff00">Core</text></svg>'},
        {"drawing_id": "d3", "x": 0, "y": 0, "svg": "not xml"},
    ]
    return build_document(
        {"project_id": "P", "name": "Lab"},
        [r1, r2, sw],
        links,
        drawings,
        [],
        SERVER,
    )


def test_build_document_nodes_and_console():
    doc = _doc()
    assert doc["name"] == "Lab"
    assert doc["gns3"] == {"server_url": SERVER.url, "project_id": "P", "project_name": "Lab"}
    nodes = {n["name"]: n for n in doc["topology"]["nodes"]}
    r1, r2, sw = nodes["R1"], nodes["R2"], nodes["SW1"]
    # 0.0.0.0 is the compute's bind address — replaced by the server host.
    assert r1["netops"] == {
        "vendor": "vyos",
        "mgmt_ip": "",
        "transport": "console",
        "console_host": "10.0.0.5",
        "console_port": 5000,
        "credential_ref": "",
    }
    assert r2["netops"]["console_host"] == "192.168.1.20"
    assert r2["netops"]["vendor"] == "mikrotik_routeros"
    # Built-in switch: drawn, not managed.
    assert "netops" not in sw
    assert sw["kind"] == "switch"
    # GNS3 reports built-ins as started, but they can't be stopped.
    assert sw["gns3"]["status"] == "always_on"
    # 60px GNS3 symbol at (100,50) is centred under the 64px canvas box.
    assert (r1["x"], r1["y"]) == (98, 48)
    assert r1["gns3"]["node_id"] == "id-R1"
    assert r1["gns3"]["ports"] == [
        {"name": "eth0", "adapter_number": 0, "port_number": 0},
        {"name": "eth1", "adapter_number": 1, "port_number": 0},
    ]
    assert (r1["gns3"]["width"], r1["gns3"]["height"]) == (60, 60)


def test_build_document_links_and_interface_names():
    doc = _doc()
    links = {link["link_id"]: link for link in doc["topology"]["links"]}
    assert set(links) == {"L1", "L2"}  # dangling link dropped
    # From the ports list, then port_name_format ("ether{port1}" -> ether3).
    assert links["L1"]["source_interface"] == "eth1"
    assert links["L1"]["target_interface"] == "ether3"
    # From the link label, then the switch's ports list.
    assert links["L2"]["source_interface"] == "ether1"
    assert links["L2"]["target_interface"] == "Ethernet3"


def test_build_document_drawings():
    shapes = [n for n in _doc()["topology"]["nodes"] if n.get("shape")]
    assert [s["shape"]["kind"] for s in shapes] == ["rect", "text"]
    assert shapes[0]["shape"]["fill"] == "#ff0000"
    assert shapes[1]["shape"]["text"] == "Core"


# ---- API -------------------------------------------------------------------


def _fake_gns3(handler):
    return httpx.MockTransport(handler)


AUTH = {"Authorization": "Bearer tok"}


def _api_client(monkeypatch, handler) -> TestClient:
    """The sidecar API, with GNS3 servers answered by `handler`."""
    real_client = gns3.Gns3Client
    monkeypatch.setattr(gns3, "Gns3Client", lambda server: real_client(server, transport=_fake_gns3(handler)))
    monkeypatch.setattr(main, "_TOKEN", "tok")
    monkeypatch.setattr(main, "_GNS3", None)
    return TestClient(main.app)


async def test_client_reports_bad_credentials():
    client = Gns3Client(SERVER, transport=_fake_gns3(lambda req: httpx.Response(401)))
    with pytest.raises(Gns3Error, match="username or password"):
        await client.version()
    await client.aclose()


def test_api_connect_and_import(monkeypatch):
    calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(f"{req.method} {req.url.path}")
        assert req.headers["authorization"].startswith("Basic ")
        path = req.url.path
        if path == "/v2/version":
            return httpx.Response(200, json={"version": "2.2.61"})
        if path == "/v2/projects":
            return httpx.Response(200, json=[{"project_id": "P", "name": "Lab", "status": "closed"}])
        if path == "/v2/projects/P/open":
            return httpx.Response(201, json={"project_id": "P", "name": "Lab", "status": "opened"})
        if path == "/v2/projects/P/nodes":
            return httpx.Response(200, json=[qemu("R1", "VyOS-hda.qcow2")])
        if path in ("/v2/projects/P/links", "/v2/projects/P/drawings", "/v2/templates"):
            return httpx.Response(200, json=[])
        return httpx.Response(404, json={"message": "nope"})

    c = _api_client(monkeypatch, handler)

    assert c.post("/gns3/import", headers=AUTH, json={"project_id": "P"}).status_code == 409

    r = c.post("/gns3/connect", headers=AUTH, json={"url": "10.0.0.5", "username": "gns3", "password": "pw"})
    assert r.status_code == 200, r.text
    assert r.json() == {
        "url": "http://10.0.0.5:3080",
        "version": "2.2.61",
        "projects": [{"project_id": "P", "name": "Lab", "status": "closed"}],
    }

    r = c.post("/gns3/import", headers=AUTH, json={"project_id": "P"})
    assert r.status_code == 200, r.text
    doc = r.json()
    assert doc["topology"]["nodes"][0]["netops"]["console_host"] == "10.0.0.5"
    assert "POST /v2/projects/P/open" in calls

    # The imported document is accepted by the topology loader as-is, with
    # no errors: a console device needs no mgmt IP, and no credential is
    # only informational.
    r = c.post("/topology", headers=AUTH, json={"document": doc}).json()
    assert r["devices_indexed"] == 1
    assert [w["code"] for w in r["warnings"]] == ["missing_credential"]

    r = c.post("/gns3/import", headers=AUTH, json={"project_id": "missing"})
    assert r.status_code == 502
    assert "nope" in r.json()["detail"]


def test_template_summary_detects_os_and_kind():
    vyos = gns3.template_summary(
        {"template_id": "T", "name": "VyOS", "category": "router", "template_type": "qemu", "hda_disk_image": "vyos.qcow2"}
    )
    assert (vyos["vendor"], vyos["kind"], vyos["builtin"]) == ("vyos", "router", False)
    switch = gns3.template_summary(
        {"template_id": "S", "name": "Ethernet switch", "category": "switch", "template_type": "ethernet_switch", "builtin": True}
    )
    assert (switch["vendor"], switch["kind"]) == (None, "switch")


def test_api_edits(monkeypatch):
    calls: list[str] = []
    created = qemu("VyOS-1", "vyos.qcow2", node_id="new", template_id="T", ports=[])

    def handler(req: httpx.Request) -> httpx.Response:
        path = req.url.path
        body = json.loads(req.content) if req.content else None
        calls.append(f"{req.method} {path} {json.dumps(body, sort_keys=True) if body else ''}".strip())
        if path == "/v2/version":
            return httpx.Response(200, json={"version": "2.2.61"})
        if path == "/v2/projects":
            return httpx.Response(200, json=[])
        if path == "/v2/templates":
            return httpx.Response(200, json=[{"template_id": "T", "name": "VyOS", "category": "router", "template_type": "qemu"}])
        if path == "/v2/projects/P/templates/T":
            return httpx.Response(201, json=created)
        if path == "/v2/projects/P/nodes/new" and req.method == "PUT":
            if body.get("name") == "bad name":
                return httpx.Response(400, json={"message": "invalid name"})
            return httpx.Response(200, json={**created, **body})
        if path == "/v2/projects/P/links" and req.method == "POST":
            return httpx.Response(201, json={"link_id": "L1"})
        if req.method == "DELETE" or path == "/v2/projects/P/close":
            return httpx.Response(204)
        return httpx.Response(404, json={"message": "nope"})

    c = _api_client(monkeypatch, handler)
    assert c.post("/gns3/connect", headers=AUTH, json={"url": "10.0.0.5"}).status_code == 200

    templates = c.get("/gns3/templates", headers=AUTH).json()
    assert templates[0]["vendor"] == "vyos"

    r = c.post(
        "/gns3/nodes/create",
        headers=AUTH,
        json={"project_id": "P", "template_id": "T", "x": 10, "y": 20, "name": "R1"},
    ).json()
    assert r["node"]["name"] == "R1" and r["warning"] is None
    assert r["node"]["netops"]["vendor"] == "vyos"
    assert 'POST /v2/projects/P/templates/T {"compute_id": "local", "x": 10, "y": 20}' in calls

    r = c.post(
        "/gns3/nodes/create",
        headers=AUTH,
        json={"project_id": "P", "template_id": "T", "x": 0, "y": 0, "name": "bad name"},
    ).json()
    assert r["node"]["name"] == "VyOS-1"  # GNS3's name kept
    assert "renaming failed" in r["warning"]

    r = c.post("/gns3/nodes/update", headers=AUTH, json={"project_id": "P", "node_id": "new", "x": 5, "y": 6})
    assert r.status_code == 200
    assert 'PUT /v2/projects/P/nodes/new {"x": 5, "y": 6}' in calls

    r = c.post(
        "/gns3/links/create",
        headers=AUTH,
        json={
            "project_id": "P",
            "a": {"node_id": "new", "adapter_number": 1, "port_number": 0},
            "b": {"node_id": "other", "adapter_number": 0, "port_number": 0},
        },
    )
    assert r.json() == {"link_id": "L1"}
    assert c.post("/gns3/links/delete", headers=AUTH, json={"project_id": "P", "link_id": "L1"}).status_code == 200
    assert c.post("/gns3/nodes/delete", headers=AUTH, json={"project_id": "P", "node_id": "new"}).status_code == 200
    assert c.post("/gns3/projects/P/close", headers=AUTH).status_code == 200
    assert "POST /v2/projects/P/close" in calls
    assert "DELETE /v2/projects/P/links/L1" in calls
    assert "DELETE /v2/projects/P/nodes/new" in calls


@pytest.mark.parametrize(
    "raw,url",
    [
        ("::1", "http://[::1]:3080"),
        ("[::1]:3081", "http://[::1]:3081"),
        ("http://[FE80::1]", "http://[fe80::1]:3080"),
        ("HTTP://Gns3.Lab:80/v2", "http://gns3.lab:80"),
        ("10.0.0.5", "http://10.0.0.5:3080"),
        ("10.0.0.5:3081", "http://10.0.0.5:3081"),
        ("https://gns3.lab/", "https://gns3.lab:3080"),
    ],
)
def test_normalize_url(raw, url):
    assert Gns3Server.normalize_url(raw) == url
    # The normalized URL is usable as an httpx base URL.
    assert httpx.URL(f"{url}/v2/version").host


@pytest.mark.parametrize(
    "raw",
    ["", "  ", "ftp://gns3.lab", "file:///etc/passwd", "http://h:notaport", "http://[::1", "::1/v2", "http://[bad]:3080"],
)
def test_normalize_url_rejects(raw):
    with pytest.raises(Gns3Error):
        Gns3Server.normalize_url(raw)


async def test_client_encodes_path_segments():
    seen: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req.url.raw_path.decode())
        return httpx.Response(200, json={})

    client = Gns3Client(SERVER, transport=_fake_gns3(handler))
    await client.node("P", "../../version")
    await client.project("..")
    await client.delete_link("P", "L?x=1")
    await client.aclose()
    assert seen == [
        "/v2/projects/P/nodes/..%2F..%2Fversion",
        "/v2/projects/%2E%2E",
        "/v2/projects/P/links/L%3Fx%3D1",
    ]


def test_api_reload_all_nodes(monkeypatch):
    calls: list[str] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(f"{req.method} {req.url.path}")
        if req.url.path == "/v2/version":
            return httpx.Response(200, json={"version": "2.2.61"})
        if req.url.path == "/v2/projects":
            return httpx.Response(200, json=[])
        if req.url.path == "/v2/projects/P/nodes" and req.method == "GET":
            return httpx.Response(200, json=[{"node_id": "n1", "name": "R1", "status": "started"}])
        return httpx.Response(204)

    c = _api_client(monkeypatch, handler)
    assert c.post("/gns3/connect", headers=AUTH, json={"url": "10.0.0.5"}).status_code == 200
    r = c.post("/gns3/nodes/action", headers=AUTH, json={"project_id": "P", "action": "reload"})
    assert r.status_code == 200
    assert "POST /v2/projects/P/nodes/reload" in calls
    assert r.json() == {"nodes": [{"node_id": "n1", "name": "R1", "status": "started"}], "failures": []}


@pytest.mark.parametrize(
    "node_type", ["cloud", "nat", "ethernet_switch", "ethernet_hub", "frame_relay_switch", "atm_switch"]
)
def test_api_status_reports_builtins_as_always_on(monkeypatch, node_type):
    def handler(req: httpx.Request) -> httpx.Response:
        if req.url.path == "/v2/version":
            return httpx.Response(200, json={"version": "2.2.61"})
        if req.url.path == "/v2/projects":
            return httpx.Response(200, json=[])
        return httpx.Response(
            200,
            json=[
                {"node_id": "c", "name": "Internet", "node_type": node_type, "status": "started"},
                {"node_id": "r", "name": "R1", "node_type": "qemu", "status": "started"},
                {"node_id": "s", "name": "R2", "node_type": "qemu", "status": "stopped"},
            ],
        )

    c = _api_client(monkeypatch, handler)
    assert c.post("/gns3/connect", headers=AUTH, json={"url": "10.0.0.5"}).status_code == 200
    r = c.get("/gns3/projects/P/status", headers=AUTH)
    assert [n["status"] for n in r.json()] == ["always_on", "started", "stopped"]


def test_lifespan_closes_gns3_client(monkeypatch):
    closed: list[bool] = []

    class FakeClient:
        async def aclose(self):
            closed.append(True)

    monkeypatch.setattr(main, "_GNS3", FakeClient())
    with TestClient(main.app):
        pass
    assert closed == [True]
    assert main._GNS3 is None
