"""The Simulator: VyOS configuration, routing, ping/traceroute, its wiring
through the executor — and, above all, that it prints what real VyOS prints.

app/src/stateCheck/fixtures/vyos-real/ holds output captured from real VyOS
routers configured exactly like the networks below; test_matches_real_vyos
runs the same commands on the Simulator and compares.
"""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.executor import Executor
from opennetops_backend.sim.vyos_config import ConfigError, ConfigTree, Unsupported
from opennetops_backend.topology import TopologyStore

REAL = Path(__file__).resolve().parents[2] / "app/src/stateCheck/fixtures/vyos-real"

R1 = [
    "set interfaces ethernet eth0 address '10.0.12.1/30'",
    "set interfaces ethernet eth0 description 'to R2'",
    "set interfaces loopback lo address '1.1.1.1/32'",
    "set protocols static route 0.0.0.0/0 next-hop 10.0.12.2",
    "set system host-name 'R1'",
]
R2 = [
    "set interfaces ethernet eth0 address '10.0.12.2/30'",
    "set interfaces ethernet eth1 address '10.0.23.1/30'",
    "set protocols static route 1.1.1.1/32 next-hop 10.0.12.1",
    "set protocols static route 3.3.3.3/32 next-hop 10.0.23.2",
]
R3 = [
    "set interfaces ethernet eth0 address '10.0.23.2/30'",
    "set interfaces ethernet eth2 disable",
    "set interfaces loopback lo address '3.3.3.3/32'",
    "set protocols static route 0.0.0.0/0 next-hop 10.0.23.1",
    "set protocols static route 192.0.2.0/24 next-hop 10.9.9.9",
]
# The "edge" captures: R1 gains these, R3 loses its default route.
R1_EDGE = R1 + [
    "set protocols static route 172.16.0.0/16 blackhole",
    "set protocols static route 172.17.0.0/16 interface eth0",
    "set protocols static route 172.18.0.0/16 next-hop 10.0.12.2",
    "set protocols static route 172.18.0.0/16 next-hop 10.0.12.6",
    "set interfaces ethernet eth1 address '10.0.15.1/24'",
    "set protocols static route 172.19.0.0/16 next-hop 10.0.15.2",
]
R3_EDGE = [line for line in R3 if "0.0.0.0/0" not in line]


def _node(nid: str, name: str, vendor: str = "vyos", simulated: bool = True, config=()):
    netops = {"vendor": vendor, "simulated": simulated, "sim_config": list(config)}
    if not simulated:
        netops.update(mgmt_ip="192.0.2.1", credential_ref="lab")
    return {"node_id": nid, "name": name, "netops": netops}


def _link(a: str, ia: str, b: str, ib: str):
    return {"source": a, "target": b, "source_interface": ia, "target_interface": ib}


def _doc(r1=R1, r2=R2, r3=R3, extra_nodes=(), extra_links=()):
    """R1 —eth0/eth0— R2 —eth1/eth0— R3, like the lab the captures came from."""
    return {
        "topology": {
            "nodes": [
                _node("a", "R1", config=r1),
                _node("b", "R2", config=r2),
                _node("c", "R3", config=r3),
                *extra_nodes,
            ],
            "links": [_link("a", "eth0", "b", "eth0"), _link("b", "eth1", "c", "eth0"), *extra_links],
        }
    }


def _store(**kw) -> TopologyStore:
    t = TopologyStore()
    count, warnings = t.load(_doc(**kw))
    assert warnings == []
    return t


@pytest.fixture
def topo() -> TopologyStore:
    return _store()


def _show(t: TopologyStore, device: str, cmd: str) -> str:
    world = sim.world_from_topology(t.list(), t.raw())
    return sim.run_batch(world, device, "show", [cmd]).outputs[0][1]


# ---- the same as real VyOS --------------------------------------------------

_MAC = re.compile(r"\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b")


def _normalize(text: str) -> str:
    """Drop what legitimately differs: MAC addresses (and the IPv6
    link-local addresses made from them), timings and route ages."""
    text = _MAC.sub("<mac>", text)
    text = re.sub(r"\b\d\d:\d\d:\d\d\b", "<age>", text)
    text = re.sub(r"time=[\d.]+ ms", "time=<t> ms", text)
    text = re.sub(r"rtt min/avg/max/mdev = \S+ ms", "rtt <t>", text)
    text = re.sub(r"\d+\.\d+ ms", "<t> ms", text)
    return "\n".join(line.rstrip() for line in text.strip("\n").splitlines())


def _normalize_ip_json(text: str) -> list:
    data = json.loads(text)
    for i in data:
        i.pop("address", None)
        for a in i["addr_info"]:
            if a["family"] == "inet6" and a["local"].startswith("fe80:"):
                a["local"] = "<link-local>"
    return data


# ospf/ belongs to test_sim_ospf.py's lab.
CAPTURES = sorted(p for d in ("base", "edge") for p in (REAL / d).glob("*.txt"))


@pytest.mark.parametrize("path", CAPTURES, ids=lambda p: f"{p.parent.name}/{p.stem}")
def test_matches_real_vyos(path: Path) -> None:
    edge = path.parent.name == "edge"
    t = _store(r1=R1_EDGE, r3=R3_EDGE) if edge else _store()
    device, slug = path.stem.split("__", 1)
    command = _command(device, slug, path.parent.name)
    got, want = _show(t, device, command), path.read_text()
    if command == "ip -j addr show":
        assert _normalize_ip_json(got) == _normalize_ip_json(want)
    else:
        assert _normalize(got) == _normalize(want)


def _command(device: str, slug: str, scenario: str) -> str:
    """The command a capture's file name stands for."""
    known = {
        "ip_-j_addr_show": "ip -j addr show",
        "show_configuration_commands_match_static": "show configuration commands | match static",
        "ping_3.3.3.3_count_1_source-address_1.1.1.1": "ping 3.3.3.3 count 1 source-address 1.1.1.1",
    }
    return known.get(slug, slug.replace("_", " "))


def test_config_errors_match_real_vyos(topo: TopologyStore) -> None:
    real = json.loads((REAL / "config-errors.json").read_text())

    def session(lines: list[str]) -> str:
        return _normalize(_execute(topo, "R2", "config", lines).results[0].output)

    for line in [
        "set interfaces ethernet eth0 address 10.0.0.300/24",
        "set protocols static route 10.0.0.1/24 next-hop 1.1.1.1",
        "set system host-name 'bad name'",
        "delete protocols static route 9.9.9.0/24",
    ]:
        assert _normalize(real[line]).replace("[edit]", "").strip() in session([line])
    out = session(["set interfaces ethernet eth9 address 10.9.9.1/24", "commit"])
    assert _normalize(real["commit"]).replace("[edit]", "").strip() in out


# ---- configuration tree --------------------------------------------------


def test_single_valued_leaf_is_replaced_and_multi_valued_appends() -> None:
    tree = ConfigTree()
    tree.set(("system", "host-name", "a"))
    tree.set(("system", "host-name", "b"))
    tree.set(("interfaces", "ethernet", "eth0", "address", "10.0.0.1/24"))
    tree.set(("interfaces", "ethernet", "eth0", "address", "10.0.1.1/24"))
    assert tree.values(("system", "host-name")) == ["b"]
    assert tree.values(("interfaces", "ethernet", "eth0", "address")) == ["10.0.0.1/24", "10.0.1.1/24"]


@pytest.mark.parametrize(
    "path",
    [
        ("protocols", "ospf", "area", "0"),
        ("interfaces", "ethernet", "eth0", "address", "2001:db8::1/64"),
        ("interfaces", "ethernet", "eth0", "vif", "10"),
    ],
)
def test_paths_outside_the_model_are_unsupported(path) -> None:
    with pytest.raises(Unsupported):
        ConfigTree().set(path)


def test_delete_removes_a_subtree_and_refuses_missing_nodes() -> None:
    tree = ConfigTree.from_commands(R2)
    tree.delete(("protocols", "static"))
    assert not tree.has(("protocols",))
    with pytest.raises(ConfigError, match="Nothing to delete"):
        tree.delete(("protocols", "static"))


# ---- behaviour beyond the captures ----------------------------------------


def test_ping_needs_a_way_back() -> None:
    # Without R2's route to R1's loopback, a ping sourced from that loopback
    # reaches R3 but its reply is dropped at R2.
    t = _store(r2=[line for line in R2 if "1.1.1.1" not in line])
    out = _show(t, "R1", "ping 3.3.3.3 count 1 source-address 1.1.1.1")
    assert "1 packets transmitted, 0 received, 100% packet loss" in out


def test_an_empty_address_on_a_connected_network_is_unreachable(topo: TopologyStore) -> None:
    t = _store(r1=R1 + ["set interfaces ethernet eth0 address '10.5.0.1/24'"])
    out = _show(t, "R1", "ping 10.5.0.9 count 1")
    assert "From 10.5.0.1 icmp_seq=1 Destination Host Unreachable" in out


def test_trace_stops_where_the_path_leaves_the_simulation() -> None:
    t = _store(
        r3=R3 + ["set interfaces ethernet eth3 address '10.0.34.1/30'",
                 "set protocols static route 10.4.0.0/16 next-hop 10.0.34.2"],
        extra_nodes=[_node("e", "Real4", simulated=False)],
        extra_links=[_link("c", "eth3", "e", "eth0")],
    )
    out = _show(t, "R3", "traceroute 10.4.0.1")
    assert out.splitlines()[-1] == "% [simulated] path leaves the simulation at Real4"


def test_a_disabled_interface_takes_its_routes_down() -> None:
    t = _store(r1=R1 + ["set interfaces ethernet eth0 disable"])
    assert "A/D" in _show(t, "R1", "show interfaces")
    assert "10.0.12.0/30" not in _show(t, "R1", "show ip route")


def test_deleting_a_link_brings_the_interface_down() -> None:
    doc = _doc()
    doc["topology"]["links"].pop(0)
    t = TopologyStore()
    t.load(doc)
    assert _show(t, "R1", "ping 3.3.3.3") == "/bin/ping: connect: Network is unreachable"
    assert "K   10.0.12.0/30 [0/0] is directly connected, eth0 inactive linkdown" in _show(
        t, "R1", "show ip route"
    )


def test_interfaces_beyond_the_nics_come_from_links() -> None:
    t = _store(extra_nodes=[_node("e", "R5")], extra_links=[_link("c", "eth6", "e", "eth0")])
    names = [line.split()[0] for line in _show(t, "R3", "show interfaces").splitlines()[3:]]
    assert names[:6] == ["eth0", "eth1", "eth2", "eth3", "eth6", "lo"]


def test_ping_accepts_timing_options(topo: TopologyStore) -> None:
    out = _show(topo, "R1", "ping 3.3.3.3 count 1 timeout 2 interval 0.2 size 100")
    assert out.splitlines()[:2] == [
        "PING 3.3.3.3 (3.3.3.3) 100(128) bytes of data.",
        "108 bytes from 3.3.3.3: icmp_seq=1 ttl=63 time=2.043 ms",
    ]


def test_unknown_commands_say_so(topo: TopologyStore) -> None:
    assert _show(topo, "R1", "show bgp summary") == (
        "% [simulated] command not supported: show bgp summary"
    )


# ---- config sessions through the executor ---------------------------------


def _execute(t: TopologyStore, device: str, mode: str, commands: list[str]):
    ex = Executor(t, None)  # type: ignore[arg-type]  # never touches the Vault
    return asyncio.run(ex.execute([{"device": device, "mode": mode, "commands": commands}]))[0]


def test_commit_stores_the_new_configuration(topo: TopologyStore) -> None:
    r = _execute(topo, "R1", "config", ["delete interfaces loopback lo", "commit"])
    assert r.ok and r.sim_config == [line for line in R1 if "1.1.1.1" not in line]
    assert topo.get("R1").sim_config == tuple(r.sim_config)
    assert topo.raw()["topology"]["nodes"][0]["netops"]["sim_config"] == r.sim_config
    assert "1.1.1.1" not in _show(topo, "R1", "show interfaces")


def test_factory_defaults_are_shown_not_stored(topo: TopologyStore) -> None:
    assert "set service ntp server time1.vyos.net" in _show(topo, "R1", "show configuration commands")
    r = _execute(topo, "R1", "config", ["set interfaces ethernet eth3 disable", "commit"])
    assert not any("ntp" in line or "hw-id" in line for line in r.sim_config or [])


def test_an_unsupported_line_rejects_the_whole_batch(topo: TopologyStore) -> None:
    r = _execute(
        topo, "R1", "config",
        ["set system host-name 'X'", "commit", "set protocols ospf area 0", "commit"],
    )
    assert not r.ok and r.sim_config is None
    assert "batch rejected" in r.results[0].output
    assert topo.get("R1").sim_config == tuple(R1)


def test_a_commit_naming_a_missing_interface_fails(topo: TopologyStore) -> None:
    r = _execute(topo, "R1", "config", ["set interfaces ethernet eth7 disable", "commit"])
    assert not r.ok and r.error == 'Commit failed: interface "eth7" does not exist'


def test_changes_without_commit_are_discarded(topo: TopologyStore) -> None:
    r = _execute(topo, "R1", "config", ["set system host-name 'X'"])
    assert r.ok and r.sim_config is None
    assert "uncommitted changes were discarded" in r.results[0].output


def test_simulation_needs_a_supported_vendor() -> None:
    t = TopologyStore()
    count, warnings = t.load({"topology": {"nodes": [_node("a", "A1", vendor="arista_eos")]}})
    assert count == 0 and warnings[0].code == "simulation_unsupported"
