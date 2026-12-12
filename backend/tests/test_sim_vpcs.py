"""Simulated VPCS hosts and unmanaged switches, checked against output
captured from real VPCS on GNS3 (tests/fixtures/vpcs-real.json): R1 eth0 —
SW1 — PC1, PC2; R1 eth1 — PC3."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.executor import Executor
from opennetops_backend.topology import TopologyStore

REAL = json.loads((Path(__file__).parent / "fixtures/vpcs-real.json").read_text())


def _doc(configs: dict[str, list[str]], switch: dict | None = None) -> dict:
    def device(name: str, vendor: str) -> dict:
        return {"node_id": name, "name": name, "kind": "router" if vendor == "vyos" else "computer",
                "netops": {"vendor": vendor, "simulated": True, "sim_config": configs.get(name, [])}}

    def link(a: str, ia: str, b: str, ib: str) -> dict:
        return {"source": a, "target": b, "source_interface": ia, "target_interface": ib}

    return {
        "topology": {
            "nodes": [
                device("R1", "vyos"),
                switch or {"node_id": "SW1", "name": "SW1", "kind": "switch", "node_type": "ethernet_switch"},
                device("PC1", "vpcs"), device("PC2", "vpcs"), device("PC3", "vpcs"),
            ],
            "links": [
                link("R1", "eth0", "SW1", "e0"), link("PC1", "eth0", "SW1", "e1"),
                link("PC2", "eth0", "SW1", "e2"), link("R1", "eth1", "PC3", "eth0"),
            ],
        }
    }


def _store(configs: dict[str, list[str]], **kw) -> TopologyStore:
    t = TopologyStore()
    count, warnings = t.load(_doc(configs, **kw))
    assert count == 4 and [w for w in warnings if w.severity != "info"] == []
    return t


def _show(t: TopologyStore, device: str, cmd: str) -> str:
    world = sim.world_from_topology(t.list(), t.raw())
    return sim.run_batch(world, device, "show", [cmd]).outputs[0][1]


def _config(t: TopologyStore, device: str, commands: list[str]):
    ex = Executor(t, None)  # type: ignore[arg-type]  # never touches the Vault
    return asyncio.run(ex.execute([{"device": device, "mode": "config", "commands": commands}]))[0]


def _normalize(text: str) -> str:
    text = re.sub(r"\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b", "<mac>", text)
    text = re.sub(r"\d+\.\d+ ms", "<t> ms", text)
    text = re.sub(r"time=[\d.]+ ms", "time=<t> ms", text)
    text = re.sub(r"rtt min/avg/max/mdev = \S+ ms", "rtt <t>", text)
    text = re.sub(r"time \d+ms", "time <t>ms", text)
    text = re.sub(r"(LPORT\s+: )\d+|127\.0\.0\.1:\d+|(?<=<mac>  )\d+", "<port>", text)
    lines = [line.rstrip() for line in text.splitlines()]
    return "\n".join(lines).strip("\n")


CASES = [
    (name, c)
    for name, sc in REAL["scenarios"].items()
    for c in sc.get("captures", [])
]


@pytest.mark.parametrize(("scenario", "capture"), CASES, ids=[f"{n}:{c['device']}:{c['command']}" for n, c in CASES])
def test_matches_real(scenario: str, capture: dict) -> None:
    t = _store(REAL["scenarios"][scenario]["configs"])
    assert _normalize(_show(t, capture["device"], capture["command"])) == _normalize(capture["output"])


CHANGES = [
    (name, c)
    for name, sc in REAL["scenarios"].items()
    for c in sc.get("changes", [])
]


@pytest.mark.parametrize(("scenario", "change"), CHANGES, ids=[f"{n}:{c['device']}:{c['command']}" for n, c in CHANGES])
def test_changes_print_like_real(scenario: str, change: dict) -> None:
    t = _store(REAL["scenarios"][scenario]["configs"])
    r = _config(t, change["device"], [change["command"]])
    assert r.ok
    assert _normalize(change["output"]) in _normalize(r.results[0].output)


def test_ip_is_stored_in_vpcs_save_format() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    r = _config(t, "PC1", ["ip 10.0.1.20 255.255.255.0 10.0.1.1"])
    assert r.sim_config == ["ip 10.0.1.20 10.0.1.1 24"]
    assert "10.0.1.20/24" in _show(t, "PC1", "show ip")


def test_a_refused_address_changes_nothing() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    r = _config(t, "PC2", ["ip 10.0.1.10/24 10.0.1.1"])  # PC1's address
    assert r.ok and r.sim_config is None


def test_changes_need_a_config_batch() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    assert "send it in a config Batch" in _show(t, "PC1", "ip 10.0.1.20/24")


def test_commands_vpcs_has_but_the_simulator_lacks() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    assert _show(t, "PC1", "show arp") == "% [simulated] command not supported: show arp"
    assert _show(t, "PC1", "ping PC4 -c 2").endswith("(only IPv4 addresses, no host names)")
    r = _config(t, "PC1", ["ip 10.0.1.20/24", "ip dhcp"])
    assert not r.ok and r.sim_config is None and "batch rejected" in r.results[0].output


def test_a_switch_with_a_device_config_is_not_a_bridge() -> None:
    # A managed switch that isn't simulated: hosts behind it are out of reach.
    managed = {"node_id": "SW1", "name": "SW1", "kind": "switch",
               "netops": {"vendor": "cisco_ios", "mgmt_ip": "192.0.2.9", "credential_ref": "lab"}}
    t = TopologyStore()
    t.load(_doc(REAL["scenarios"]["all-configured"]["configs"], switch=managed))
    out = _show(t, "PC1", "ping 10.0.1.11 -c 1")
    assert out.splitlines()[-1] == "% [simulated] path leaves the simulation at SW1"


def test_a_hub_drawn_on_the_canvas_bridges_like_a_switch() -> None:
    # Only a GNS3 import gives a hub the ethernet_hub node_type; one saved by
    # the app carries its Kind and node_type "hub".
    hub = {"node_id": "SW1", "name": "SW1", "kind": "hub", "node_type": "hub"}
    t = _store(REAL["scenarios"]["all-configured"]["configs"], switch=hub)
    assert "timeout" not in _show(t, "PC1", "ping 10.0.1.11 -c 1")


def test_hosts_do_not_forward() -> None:
    # R1 routing 10.9.0.0/16 to PC3 doesn't make PC3 a router.
    cfg = dict(REAL["scenarios"]["all-configured"]["configs"])
    cfg["R1"] = cfg["R1"] + ["set protocols static route 10.9.0.0/16 next-hop 10.0.2.10"]
    t = _store(cfg)
    assert "timeout" in _show(t, "PC1", "ping 10.9.0.1 -c 1")


# ---- paths for the canvas ---------------------------------------------------


def _path(t: TopologyStore, device: str, cmd: str):
    ex = Executor(t, None)  # type: ignore[arg-type]
    return asyncio.run(ex.execute([{"device": device, "mode": "show", "commands": [cmd]}]))[0].results[0].sim_path


def test_a_ping_reports_its_path_both_ways() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    p = _path(t, "PC1", "ping 10.0.2.10 -c 1")
    assert p["source"] == "PC1" and p["destination"] == "10.0.2.10" and p["command"] == "ping"
    assert p["forward"] == {
        "hops": [
            {"from": "PC1", "from_iface": "eth0", "to": "R1", "to_iface": "eth0"},
            {"from": "R1", "from_iface": "eth1", "to": "PC3", "to_iface": "eth0"},
        ],
        "outcome": "reached", "at": "PC3", "outside": None,
    }
    assert [(h["from"], h["to"]) for h in p["reverse"]["hops"]] == [("PC3", "R1"), ("R1", "PC1")]


def test_a_lost_reply_shows_where_it_was_lost() -> None:
    t = _store(REAL["scenarios"]["pc3-no-gateway"]["configs"])
    p = _path(t, "PC1", "trace 10.0.2.10 -m 3")
    assert p["forward"]["outcome"] == "reached"
    assert (p["reverse"]["outcome"], p["reverse"]["at"]) == ("no_route", "PC3")


def test_a_router_that_gives_up_answers_from_there() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    p = _path(t, "PC1", "ping 8.8.8.8 -c 1")
    assert (p["forward"]["outcome"], p["forward"]["at"]) == ("no_route", "R1")
    assert p["reverse"]["outcome"] == "reached" and p["reverse"]["at"] == "PC1"


def test_only_probes_have_paths() -> None:
    t = _store(REAL["scenarios"]["all-configured"]["configs"])
    assert _path(t, "PC1", "show ip") is None
    assert _path(t, "R1", "show interfaces") is None
    assert _path(t, "R1", "ping 10.0.1.10 count 1")["forward"]["at"] == "PC1"
    assert _path(t, "PC3", "ping 10.0.1.10 -c 1") is not None
    t2 = _store(REAL["scenarios"]["pc3-no-address"]["configs"])
    assert _path(t2, "PC3", "ping 10.0.2.1 -c 1") is None  # nothing to send from
