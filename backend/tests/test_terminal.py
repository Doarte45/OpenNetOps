"""Terminal sessions on Simulated devices: one line at a time through
POST /terminal/sim/line, with the session state carried by the caller."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from opennetops_backend import main
from opennetops_backend.topology import TopologyStore

TOKEN = "test-sidecar-token"
AUTH = {"Authorization": f"Bearer {TOKEN}"}


def _doc() -> dict:
    def device(name: str, vendor: str, config: list[str], simulated: bool = True) -> dict:
        netops = {"vendor": vendor, "simulated": simulated, "sim_config": config}
        if not simulated:
            netops.update(mgmt_ip="192.0.2.1", credential_ref="lab")
        return {"node_id": name, "name": name, "netops": netops}

    def link(a: str, ia: str, b: str, ib: str) -> dict:
        return {"source": a, "target": b, "source_interface": ia, "target_interface": ib}

    return {
        "topology": {
            "nodes": [
                device("R1", "vyos", ["set interfaces ethernet eth0 address '10.0.0.1/24'", "set system host-name 'R1'"]),
                device("PC1", "vpcs", []),
                device("Real", "vyos", [], simulated=False),
            ],
            "links": [link("R1", "eth0", "PC1", "eth0")],
        }
    }


@pytest.fixture
def topo(monkeypatch) -> TopologyStore:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    t = TopologyStore()
    t.load(_doc())
    # The router was built with the module's store; point it at this one.
    monkeypatch.setattr(main._TOPOLOGY, "_raw", t._raw)
    monkeypatch.setattr(main._TOPOLOGY, "_devices", t._devices)
    return main._TOPOLOGY


class Session:
    def __init__(self, client: TestClient, device: str) -> None:
        self.client, self.device, self.state = client, device, {}
        self.prompt = self.send("")["prompt"]

    def send(self, line: str) -> dict:
        r = self.client.post(
            "/terminal/sim/line", json={"device": self.device, "line": line, "state": self.state}, headers=AUTH
        )
        assert r.status_code == 200, r.text
        body = r.json()
        self.state, self.prompt = body["state"], body["prompt"]
        return body


@pytest.fixture
def client(topo: TopologyStore) -> TestClient:
    return TestClient(main.app)


def test_needs_auth(client: TestClient) -> None:
    assert client.post("/terminal/sim/line", json={"device": "R1"}).status_code == 401


def test_only_simulated_devices(client: TestClient) -> None:
    r = client.post("/terminal/sim/line", json={"device": "Real"}, headers=AUTH)
    assert r.status_code == 400
    assert client.post("/terminal/sim/line", json={"device": "Nope"}, headers=AUTH).status_code == 404


def test_vyos_op_mode(client: TestClient) -> None:
    s = Session(client, "R1")
    assert s.prompt == "vyos@R1:~$ "
    assert "10.0.0.1/24" in s.send("show interfaces")["output"]
    assert s.send("exit")["closed"] is True


def test_vyos_commit_stores_the_configuration(client: TestClient, topo: TopologyStore) -> None:
    s = Session(client, "R1")
    s.send("configure")
    assert s.prompt == "[edit]\nvyos@R1# "
    assert s.send("set interfaces ethernet eth0 description 'to PC1'")["output"] == ""
    assert "description" in s.send("show")["output"]
    # Uncommitted: the running configuration doesn't have it yet.
    assert "to PC1" not in s.send("run show configuration commands")["output"]
    assert "Cannot exit" in s.send("exit")["output"]
    body = s.send("commit")
    assert body["config"] is not None and any("to PC1" in line for line in body["config"])
    assert any("to PC1" in line for line in topo.get("R1").sim_config)
    assert s.send("exit")["output"] == "exit"
    assert s.prompt == "vyos@R1:~$ "


def test_vyos_rejects_bad_lines_without_losing_good_ones(client: TestClient) -> None:
    s = Session(client, "R1")
    s.send("configure")
    s.send("set interfaces ethernet eth0 mtu 1400")
    assert "Configuration path: [bogus] is not valid" in s.send("set bogus thing")["output"]
    assert s.state["pending"] == ["set interfaces ethernet eth0 mtu 1400"]
    s.send("discard")
    assert s.state["pending"] == []
    assert s.send("commit")["output"] == "No configuration changes to commit"


def test_vyos_commit_refused_for_missing_interface(client: TestClient) -> None:
    s = Session(client, "R1")
    s.send("configure")
    s.send("set interfaces ethernet eth9 address '10.9.9.1/24'")
    body = s.send("commit")
    assert "Commit failed" in body["output"] and body["config"] is None
    assert s.state["pending"]  # still there to fix or discard


def test_vpcs_applies_at_once(client: TestClient, topo: TopologyStore) -> None:
    s = Session(client, "PC1")
    assert s.prompt == "PC1> "
    body = s.send("ip 10.0.0.10 10.0.0.1 24")
    assert body["config"] == ["ip 10.0.0.10 10.0.0.1 24"]
    assert "10.0.0.10" in s.send("show ip")["output"]
    assert s.send("quit")["closed"] is True


def test_help_key(client: TestClient) -> None:
    """VyOS's `?` key: the unfinished line is answered with what may follow
    it, and the session is left as it was. VPCS types its `?`."""
    s = Session(client, "R1")
    assert s.send("")["help_key"] is True
    assert Session(client, "PC1").send("")["help_key"] is False
    s.send("configure")
    r = client.post(
        "/terminal/sim/line",
        json={"device": "R1", "line": "set interfaces ", "state": s.state, "help": True},
        headers=AUTH,
    ).json()
    assert r["output"].startswith("Possible completions:")
    assert r["state"] == s.state and r["config"] is None


# ---- live sessions over the WebSocket ---------------------------------------

from opennetops_backend import terminal_ws  # noqa: E402
from opennetops_backend.creds import Credential, CredentialStore  # noqa: E402
from opennetops_backend.terminal_lines import DO, IAC, SB, SE, WILL, TelnetFilter  # noqa: E402


def test_telnet_filter_answers_negotiation_and_keeps_data() -> None:
    f = TelnetFilter()
    # WILL ECHO, DO NAWS (31), then "login: " split around an escaped 255 and
    # a subnegotiation cut across two reads.
    data, reply = f.feed(bytes([IAC, WILL, 1, IAC, DO, 31]) + b"log" + bytes([IAC, IAC, IAC, SB, 24]))
    assert data == b"log\xff"
    assert reply == bytes([IAC, DO, 1, IAC, 252, 31])
    data, reply = f.feed(bytes([1, IAC, SE]) + b"in: ")
    assert (data, reply) == (b"in: ", b"")


class FakeLine:
    def __init__(self) -> None:
        import queue

        self.q: "queue.Queue[bytes]" = queue.Queue()
        self.written: list[bytes] = []
        self.q.put(b"R1# ")

    def read(self) -> bytes:
        return self.q.get()

    def write(self, data: bytes) -> None:
        self.written.append(data)
        self.q.put(b"echo:" + data)

    def resize(self, cols: int, rows: int) -> None:
        self.written.append(f"resize {cols}x{rows}".encode())

    def close(self) -> None:
        self.q.put(b"")


def _real_doc(credential_ref: str = "") -> dict:
    netops = {"vendor": "vyos", "mgmt_ip": "192.0.2.10", "credential_ref": credential_ref}
    return {"topology": {"nodes": [{"node_id": "r", "name": "Real", "netops": netops}], "links": []}}


@pytest.fixture
def real(monkeypatch) -> TopologyStore:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    t = TopologyStore()
    t.load(_real_doc("lab"))
    monkeypatch.setattr(main._TOPOLOGY, "_raw", t._raw)
    monkeypatch.setattr(main._TOPOLOGY, "_devices", t._devices)
    return main._TOPOLOGY


def _open(ws, **extra) -> dict:
    ws.send_json({"type": "open", "token": TOKEN, "device": "Real", "cols": 100, "rows": 30, **extra})
    return ws.receive_json()


def test_ws_rejects_a_bad_token(real: TopologyStore) -> None:
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        ws.send_json({"type": "open", "token": "nope", "device": "Real"})
        assert ws.receive_json()["code"] == "unauthorized"


def test_ws_asks_to_unlock_the_vault(real: TopologyStore, monkeypatch) -> None:
    monkeypatch.setattr(main, "_CREDS", None)
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        assert _open(ws)["code"] == "locked"


def test_ws_asks_for_a_login_when_the_device_has_none(real: TopologyStore, monkeypatch) -> None:
    real.load(_real_doc(""))
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        assert _open(ws)["code"] == "needs_credential"


def test_ws_bridges_the_line(real: TopologyStore, monkeypatch, tmp_path) -> None:
    store = CredentialStore.create(tmp_path / "v.enc", "pw")
    store.put("lab", Credential(username="admin", password="secret"))
    monkeypatch.setattr(main, "_CREDS", store)
    opened = {}

    def fake_ssh(host, port, username, password, cols, rows):
        opened.update(host=host, port=port, username=username, password=password, size=(cols, rows))
        return line

    line = FakeLine()
    monkeypatch.setattr(terminal_ws, "SshLine", fake_ssh)
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        assert _open(ws) == {"type": "connected", "transport": "ssh"}
        assert ws.receive_json() == {"type": "output", "data": "R1# "}
        ws.send_json({"type": "input", "data": "show version\r"})
        assert ws.receive_json() == {"type": "output", "data": "echo:show version\r"}
        ws.send_json({"type": "resize", "cols": 120, "rows": 40})
        line.close()
        assert ws.receive_json() == {"type": "closed"}
    assert opened == {"host": "192.0.2.10", "port": 22, "username": "admin", "password": "secret", "size": (100, 30)}
    assert b"resize 120x40" in line.written


def test_ws_uses_a_typed_login(real: TopologyStore, monkeypatch) -> None:
    real.load(_real_doc(""))
    seen = {}

    def fake_ssh(host, port, username, password, cols, rows):
        seen.update(username=username, password=password)
        return FakeLine()

    monkeypatch.setattr(terminal_ws, "SshLine", fake_ssh)
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        assert _open(ws, username="u", password="p")["type"] == "connected"
    assert seen == {"username": "u", "password": "p"}


def test_ws_console_reports_busy_and_types_the_credential(monkeypatch, tmp_path) -> None:
    monkeypatch.setattr(main, "_TOKEN", TOKEN)
    t = TopologyStore()
    netops = {"vendor": "vyos", "transport": "console", "console_host": "gns3", "console_port": 5000,
              "credential_ref": "lab"}
    t.load({"topology": {"nodes": [{"node_id": "c", "name": "Con", "netops": netops}], "links": []}})
    monkeypatch.setattr(main._TOPOLOGY, "_raw", t._raw)
    monkeypatch.setattr(main._TOPOLOGY, "_devices", t._devices)
    store = CredentialStore.create(tmp_path / "v.enc", "pw")
    store.put("lab", Credential(username="vyos", password="s3cret"))
    monkeypatch.setattr(main, "_CREDS", store)
    busy = {"Con": False}
    monkeypatch.setattr(main._EXECUTOR, "busy", lambda name: busy[name])
    monkeypatch.setattr(terminal_ws, "BUSY_POLL", 0.01)

    class Console(FakeLine):
        def write(self, data: bytes) -> None:
            self.written.append(data)
            if data == b"vyos\r":
                self.q.put(b"Password: ")

    line = Console()
    monkeypatch.setattr(terminal_ws, "TelnetLine", lambda host, port: line)
    with TestClient(main.app).websocket_connect("/terminal/ws") as ws:
        ws.send_json({"type": "open", "token": TOKEN, "device": "Con"})
        assert ws.receive_json() == {"type": "connected", "transport": "console"}
        assert ws.receive_json()["type"] == "output"  # the first prompt
        busy["Con"] = True
        assert ws.receive_json() == {"type": "busy", "value": True}
        busy["Con"] = False
        assert ws.receive_json() == {"type": "busy", "value": False}
        ws.send_json({"type": "send_credential"})
        assert ws.receive_json() == {"type": "output", "data": "Password: "}
        line.close()
        assert ws.receive_json() == {"type": "closed"}
    assert line.written == [b"vyos\r", b"s3cret\r"]
