"""The simulated Cisco 7200 (IOS 15.2): above all, that it prints what the
lab 7200 printed. tests/fixtures/ios-real.json holds the captures: three
routers in a line, each configured as its `configs` entry says; this suite
builds the same network in the Simulator and compares, command by command.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.sim import ios
from opennetops_backend.sim.ios_cli import canonical_iface
from opennetops_backend.topology import TopologyStore

REAL = json.loads((Path(__file__).parent / "fixtures/ios-real.json").read_text())
ROUTERS = ("R1", "R2", "R3")

# Captured output the Simulator deliberately doesn't reproduce.
SKIP = {
    # R3's first CDP advertisement from R2 hadn't arrived yet.
    ("R3", "show cdp neighbors"), ("R3", "show cdp neighbors detail"),
    # Lab artefacts: an NVRAM written by another image asks to confirm,
    # and the console's own logout banner.
    "write memory", "copy running-config startup-config", "exit",
    # `mtu` on these port adapters isn't modelled (`ip mtu` is).
    "mtu 100", "mtu 1600", "mtu 1400", "no mtu",
}


def _norm(text: str) -> str:
    """Drop what legitimately differs: MAC addresses, timings, counters,
    uptimes, secrets' salts, ARP entries still being resolved, and the
    console's `privilege level 15` (a simulated console opens in user
    EXEC)."""
    subs = [
        (r"\b[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}\b", "<mac>"),
        (r"\d+/\d+/\d+ ms", "<rtt> ms"),
        (r"\d+ msec", "<t> msec"),
        (r", \d+ ms$", ", <t> ms"),
        (r"uptime is .*", "uptime is <up>"),
        (r"(Holdtime : )\d+", r"\1<h>"),
        (r"^(\S+\s+(Fas|Gig) \d/\d\s+)\d+", r"\1<h>"),
        (r"Current configuration : \d+ bytes", "Current configuration : <n> bytes"),
        (r"! Last configuration change at .*\n!\n", ""),
        (r"^ privilege level 15\n", ""),
        (r"(Last input|output) [\d:]+", r"\1 never"),
        (r"\b\d+ (packets (input|output)), \d+ bytes", r"0 \1, 0 bytes"),
        (r"\d+ interface resets", "0 interface resets"),
        (r"Received \d+ broadcasts", "Received 0 broadcasts"),
        (r"^Internet  \S+ +0   Incomplete .*\n?", ""),
        (r"\$1\$\S+", "<md5>"),
    ]
    for pattern, repl in subs:
        text = re.sub(pattern, repl, text, flags=re.M)
    text = re.sub(r"^(Internet  \S+ +)(\d+)", lambda m: m.group(1) + " " * (len(m.group(2)) - 1) + "0", text, flags=re.M)
    return "\n".join(line.rstrip() for line in text.strip("\n").split("\n"))


def _world() -> sim.World:
    nodes = {r: sim.SimNode(r, "cisco_ios", ()) for r in ROUTERS}
    world = sim.World(nodes, [((a, ia), (b, ib)) for a, ia, b, ib in REAL["links"]])
    for r in ROUTERS:
        lines = [c for c in REAL["configs"][r] if c not in ("configure terminal", "end")]
        res = sim.run_batch(world, r, "config", lines)
        assert res.ok, res.outputs
        world = world.with_tree(r, ios.load(res.config))
    return world


@pytest.fixture(scope="module")
def world() -> sim.World:
    return _world()


def _show(world: sim.World, device: str, cmd: str) -> str:
    return sim.run_batch(world, device, "show", [cmd]).outputs[0][1]


# ---- the same as real IOS ----------------------------------------------------------


CAPTURED = [
    (section, r, cmd)
    for section in ("base", "probes")
    for r in ROUTERS
    for cmd in REAL[section][r]
    if (r, cmd) not in SKIP and not (section == "probes" and cmd == "show arp" and r == "R1")
]


@pytest.mark.parametrize(("section", "device", "cmd"), CAPTURED)
def test_matches_real_ios(world: sim.World, section: str, device: str, cmd: str) -> None:
    assert _norm(_show(world, device, cmd)) == _norm(REAL[section][device][cmd])


def test_factory_configuration_matches_a_fresh_router() -> None:
    w = sim.World({"R1": sim.SimNode("R1", "cisco_ios", ())}, [])
    for cmd in ("show running-config", "show ip interface brief", "show interfaces", "show ip route", "show version"):
        assert _norm(_show(w, "R1", cmd)) == _norm(REAL["factory"][cmd]), cmd


def _replay(world: sim.World, device: str, transcript: list, mode: str) -> sim.World:
    """Type a console transcript into the simulated Terminal; each line must
    print what the lab printed and leave the same prompt."""
    state: dict = {"mode": mode}
    for line, raw in transcript:
        if line.endswith("?"):
            continue
        r = sim.run_line(world, device, state, line)
        state = r.state
        if r.config is not None:
            world = world.with_tree(device, ios.load(r.config))
        if line in SKIP:
            continue
        echo, *body, prompt = raw.split("\n")
        assert _norm(r.output) == _norm("\n".join(body)), line
        assert r.prompt == prompt.strip(), line
    return world


@pytest.mark.parametrize(("section", "device"), [("exec_errors", "R1"), ("config_errors", "R1"), ("management", "R3")])
def test_console_transcripts_match(world: sim.World, section: str, device: str) -> None:
    _replay(world, device, REAL[section], "exec")


def test_neighbour_after_management_matches_real(world: sim.World) -> None:
    """R2 once R3's management transcript ran: CDP, and `show ip interface`,
    which a State check reads for addresses and the IP MTU."""
    world = _replay(world, "R3", REAL["management"], "exec")
    for cmd, real in REAL["cdp_R2_after_management"].items():
        if cmd == "show interfaces description":  # not modelled
            continue
        assert _norm(_show(world, "R2", cmd)) == _norm(real), cmd


def _help_rows(text: str) -> dict[str, str]:
    rows = {}
    for line in text.split("\n"):
        m = re.match(r"^  (\S+)(?:\s{2,}(.*))?$", line)
        if m:
            rows[m.group(1)] = (m.group(2) or "").rstrip()
    return rows


def test_help_rows_are_real_iose(world: sim.World) -> None:
    """Every row `?` prints is a row real IOS printed for the same line
    (it prints fewer: only what the Simulator models)."""
    state: dict = {"mode": "exec"}
    checked = 0
    for line, raw in REAL["help"]:
        if not line.endswith("?"):
            state = sim.run_line(world, "R2", state, line).state
            continue
        text = line[:-1]
        got = sim.complete(world, "R2", state, text)
        real_body = raw.split("\n", 1)[1]
        if text and not text.endswith(" "):
            assert set(got.split()) <= set(real_body.split()), line
        else:
            real = _help_rows(real_body)
            for word, help_ in _help_rows(got).items():
                assert real.get(word) == help_, (line, word)
        checked += 1
    assert checked > 50


# ---- configuration ----------------------------------------------------------------------


def test_stored_configuration_round_trips(world: sim.World) -> None:
    for r in ROUTERS:
        cfg = world.tree(r)
        stored = ios.dump(cfg)
        assert ios.dump(ios.load(stored)) == stored
        assert ios.load(stored) == cfg


def test_stored_configuration_is_only_what_differs_from_factory(world: sim.World) -> None:
    assert ios.dump(ios.load([])) == []
    assert ios.dump(world.tree("R2")) == [
        "interface FastEthernet0/0",
        " ip address 10.0.12.2 255.255.255.252",
        "interface FastEthernet1/0",
        " ip address 10.0.23.1 255.255.255.252",
        "ip route 1.1.1.1 255.255.255.255 10.0.12.1",
        "ip route 3.3.3.3 255.255.255.255 10.0.23.2",
    ]


def test_secrets_are_never_stored_in_clear(world: sim.World) -> None:
    res = sim.run_batch(world, "R1", "config", ["enable secret s3cret", "username bob password hunter2"])
    assert res.ok
    assert not any("s3cret" in line or "hunter2" in line for line in res.config)
    w = world.with_tree("R1", ios.load(res.config))
    assert "username bob password hunter2" in _show(w, "R1", "show running-config")


def test_unsupported_line_rejects_the_whole_batch(world: sim.World) -> None:
    res = sim.run_batch(world, "R1", "config", ["hostname X1", "router bgp 65000"])
    assert not res.ok and res.config is None
    assert "% [simulated] command not supported: router bgp 65000" in res.outputs[0][1]
    assert "batch rejected" in res.outputs[0][1]


def test_refused_line_fails_the_batch_but_the_rest_apply(world: sim.World) -> None:
    res = sim.run_batch(
        world, "R1", "config",
        ["interface Loopback7", "ip address 10.0.12.9 255.255.255.0", "ip address 7.7.7.7 255.255.255.255"],
    )
    assert not res.ok
    assert res.error == "ip address 10.0.12.9 255.255.255.0: % 10.0.12.0 overlaps with FastEthernet0/0"
    assert "interface Loopback7\n ip address 7.7.7.7 255.255.255.255" in "\n".join(res.config)


def test_session_words_in_a_config_batch_are_harmless(world: sim.World) -> None:
    res = sim.run_batch(
        world, "R1", "config",
        ["configure terminal", "hostname EDGE", "end", "write memory", "conf t", "ip route 9.9.9.0 255.255.255.0 Null0", "exit"],
    )
    assert res.ok, res.outputs
    assert "hostname EDGE" in res.config and "ip route 9.9.9.0 255.255.255.0 Null0" in res.config


def test_static_route_next_hops_do_not_resolve_through_the_default(world: sim.World) -> None:
    routes = _show(world, "R3", "show ip route")
    assert "192.0.2.0" not in routes  # its next hop is only reachable by the default route


def test_unlinked_ports_have_carrier(world: sim.World) -> None:
    """Dynamips ports never lose carrier: R1's Fa1/0 has no Link but is up."""
    assert "FastEthernet1/0        10.0.15.1       YES manual up                    up" in _show(world, "R1", "show ip interface brief")


# ---- the Terminal -------------------------------------------------------------------------


def _type(world: sim.World, device: str, lines: list[str]) -> list[sim.LineResult]:
    state: dict = {}
    out = []
    for line in lines:
        r = sim.run_line(world, device, state, line)
        state = r.state
        if r.config is not None:
            world = world.with_tree(device, ios.load(r.config))
        out.append(r)
    return out


def test_terminal_modes_and_prompts(world: sim.World) -> None:
    rs = _type(world, "R1", ["", "show running-config", "enable", "conf t", "int lo9", "ip addr 9.9.9.9 255.255.255.255", "hostname EDGE", "end", "disable"])
    assert [r.prompt for r in rs] == ["R1>", "R1>", "R1#", "R1(config)#", "R1(config-if)#", "R1(config-if)#", "EDGE(config)#", "EDGE#", "EDGE>"]
    assert "% Invalid input detected at '^' marker." in rs[1].output
    assert rs[5].config is not None and " ip address 9.9.9.9 255.255.255.255" in rs[5].config


def test_do_runs_exec_commands_from_configuration(world: sim.World) -> None:
    rs = _type(world, "R1", ["enable", "configure terminal", "interface Fa0/0", "do sh ip int br | i Fast"])
    assert rs[-1].prompt == "R1(config-if)#"
    assert rs[-1].output.startswith("FastEthernet0/0        10.0.12.1")


def test_help_key_and_abbreviations(world: sim.World) -> None:
    assert sim.complete(world, "R1", {"mode": "exec"}, "sh?".rstrip("?")) == "show  \n"
    assert "  route      IP routing table" in sim.complete(world, "R1", {"mode": "exec"}, "sh ip ")
    out = _show(world, "R1", "sh ip ro 172.18.0.0")
    assert out.startswith("Routing entry for 172.18.0.0/16")


# ---- with the rest of the network -----------------------------------------------------------


def test_ios_and_vyos_route_to_each_other() -> None:
    nodes = {
        "C1": sim.SimNode("C1", "cisco_ios", (
            "interface FastEthernet0/0", " ip address 10.1.0.1 255.255.255.0",
            "ip route 0.0.0.0 0.0.0.0 10.1.0.2",
        )),
        "V1": sim.SimNode("V1", "vyos", (
            "set interfaces ethernet eth0 address '10.1.0.2/24'",
            "set interfaces loopback lo address '2.2.2.2/32'",
        )),
    }
    # The Link names the Cisco port the short way.
    w = sim.World(nodes, [(("C1", ios.link_iface("Fa0/0")), ("V1", "eth0"))])
    assert "!!!!!" in _show(w, "C1", "ping 2.2.2.2")
    path = sim.run_batch(w, "C1", "show", ["ping 2.2.2.2"]).paths[0]
    assert path["forward"]["outcome"] == "reached"
    assert "10.1.0.2" in _show(w, "C1", "show arp")


def test_topology_links_may_name_ports_the_short_way() -> None:
    def node(nid: str, name: str, config: list[str]) -> dict:
        return {"node_id": nid, "name": name, "netops": {"vendor": "cisco_ios", "simulated": True, "sim_config": config}}

    t = TopologyStore()
    t.load({"topology": {
        "nodes": [
            node("a", "C1", ["interface FastEthernet0/0", " ip address 10.2.0.1 255.255.255.0"]),
            node("b", "C2", ["interface GigabitEthernet3/0", " ip address 10.2.0.2 255.255.255.0"]),
        ],
        "links": [{"source": "a", "target": "b", "source_interface": "fa0/0", "target_interface": "Gi3/0"}],
    }})
    world = sim.world_from_topology(t.list(), t.raw())
    assert "!!!!!" in _show(world, "C1", "ping 10.2.0.2")
    assert "C2               Fas 0/0" in _show(world, "C1", "show cdp neighbors")



def test_topology_warns_about_a_port_the_7200_lacks() -> None:
    def node(nid: str, name: str) -> dict:
        return {"node_id": nid, "name": name, "netops": {"vendor": "cisco_ios", "simulated": True}}

    t = TopologyStore()
    _, warnings = t.load({"topology": {
        "nodes": [node("a", "C1"), node("b", "C2")],
        "links": [
            {"source": "a", "target": "b", "source_interface": "Fa0/0", "target_interface": "Fa0/0"},
            {"source": "a", "target": "b", "source_interface": "GigabitEthernet0/1", "target_interface": "Fa1/0"},
        ],
    }})
    unknown = [(w.node_name, w.message) for w in warnings if w.code == "unknown_port"]
    assert unknown == [("C1", "C1: no port GigabitEthernet0/1 on this simulated device; its Link is ignored.")]

@pytest.mark.parametrize(("typed", "name"), [("fa0/0", "FastEthernet0/0"), ("Gi 3/0", "GigabitEthernet3/0"), ("lo0", "Loopback0"), ("eth0", None)])
def test_canonical_interface_names(typed: str, name: str | None) -> None:
    assert canonical_iface(typed) == name
