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
    assert "not supported" in s.send("set bogus thing")["output"]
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
