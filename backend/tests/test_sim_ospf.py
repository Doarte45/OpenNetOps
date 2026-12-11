"""Simulated OSPF, checked against real VyOS (FRR 10) captured on GNS3:
tests/fixtures/ospf-real.json. Four routers in two areas with an MTU
mismatch, an area mismatch, a passive side, an area range, and scenarios
that change one thing each."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.executor import Executor
from opennetops_backend.topology import TopologyStore

REAL = json.loads((Path(__file__).parent / "fixtures/ospf-real.json").read_text())


def _doc(configs: dict[str, list[str]]) -> dict:
    nodes = [
        {"node_id": n, "name": n, "netops": {"vendor": "vyos", "simulated": True, "sim_config": c}}
        for n, c in configs.items()
    ]
    nodes += [{"node_id": s, "name": s, "kind": "switch"} for s in ("SW1", "SW2")]

    def link(a: str, ia: str, b: str, ib: str) -> dict:
        return {"source": a, "target": b, "source_interface": ia, "target_interface": ib}

    links = [
        link("R1", "eth0", "R2", "eth0"), link("R2", "eth1", "R3", "eth0"), link("R1", "eth1", "R4", "eth0"),
        link("R3", "eth1", "R4", "eth1"), link("R2", "eth2", "R4", "eth2"),
        link("R3", "eth2", "SW1", "e0"), link("R3", "eth3", "SW1", "e1"),
        link("R1", "eth3", "SW2", "e0"), link("R2", "eth3", "SW2", "e1"), link("R4", "eth3", "SW2", "e2"),
    ]
    return {"topology": {"nodes": nodes, "links": links}}


def _store(configs: dict[str, list[str]]) -> TopologyStore:
    t = TopologyStore()
    count, warnings = t.load(_doc(configs))
    assert count == 4 and warnings == []
    return t


def _show(t: TopologyStore, device: str, cmd: str) -> str:
    world = sim.world_from_topology(t.list(), t.raw())
    return sim.run_batch(world, device, "show", [cmd]).outputs[0][1]


ROLE = r"(DROther|Backup|DR)"


def _normalize(text: str) -> str:
    """Mask what legitimately differs: timers, ages, checksums, LSA counts
    and retransmission counters; and DR/BDR roles, which on real routers
    depend on which one came up first."""
    subs = [
        (r"\b\d\d:\d\d:\d\d\b", "<age>"),
        (r"\b(\d+h)?(\d+m)?\d+(\.\d+)?s\b", "<t>"),
        (r"0x[0-9a-f]{8}", "<sum>"),
        (r"(Number of [\w ]*LSA) \d+", r"\1 <n>"),
        (r"executed \d+ times", "executed <n> times"),
        (r"SPF algorithm last executed .* ago", "SPF algorithm last executed <t> ago"),
        (r"Last SPF duration \d+ usecs", "Last SPF duration <n> usecs"),
        (r"Hello due in \S+", "Hello due in <t>"),
        (r"LSA retransmissions: \d+", "LSA retransmissions: <n>"),
        (r"(\s+\d+){3}\s*$", " <counters>"),
        (rf"(Full|2-Way|ExStart|Exchange)/{ROLE} *", r"\1/<role> "),
        (rf"State {ROLE},", "State <role>,"),
        (r"  (Backup )?Designated Router \(ID\).*|  No backup designated router on this network", "  <dr>"),
        (r"Multicast group memberships: .*", "Multicast group memberships: <groups>"),
    ]
    lines = []
    for line in text.splitlines():
        # Blank lines come and go with the console's paging.
        if "Saved Network-LSA sequence number" in line or not line.strip():
            continue
        for pat, rep in subs:
            line = re.sub(pat, rep, line)
        if "<t>" in line and "<counters>" in line:
            line = re.sub(r" {2,}", " ", line)  # neighbour columns widen with the uptime
        lines.append(line.rstrip())
    lines = _sort_via_blocks(lines)
    out = [ln for i, ln in enumerate(lines) if not (ln == "  <dr>" and i and lines[i - 1] == "  <dr>")]
    return "\n".join(out).strip("\n")


def _sort_via_blocks(lines: list[str]) -> list[str]:
    """`show ip ospf route` lists equal-cost next hops in the order SPF
    found them; compare them as a set."""
    out: list[str] = []
    block: list[str] = []
    for line in lines + [""]:
        if line.startswith(" " * 27 + "via "):
            block.append(line)
            continue
        out += sorted(block)
        block = []
        out.append(line)
    return out[:-1]


ROLE_KEYS = {"state", "drId", "drAddress", "bdrId", "bdrAddress", "mcastMemberOspfAllRouters",
             "mcastMemberOspfDesignatedRouters", "networkLsaSequence", "timerHelloInMsecs",
             "role", "nbrState", "upTimeInMsec", "routerDeadIntervalTimerDueMsec", "upTime",
             "deadTime", "linkStateRetransmissionListCounter", "spfLastExecutedMsecs",
             "spfExecutedCounter", "lsaRetransmissions"}


def _normalize_json(text: str):
    def walk(v):
        if isinstance(v, dict):
            return {k: walk(x) for k, x in v.items()
                    if k not in ROLE_KEYS and not re.match(r"lsa\w*(Number|Checksum|Counter)$", k)}
        if isinstance(v, list):
            return [walk(x) for x in v]
        return v
    return walk(json.loads(text))


CASES = [(name, c) for name, sc in REAL["scenarios"].items() for c in sc["captures"]]


def _drop_stale_local(text: str) -> str:
    """After an interface's MTU changes, FRR keeps a stale `L *` copy of its
    local route beside the `L>*` one."""
    lines = text.splitlines()
    selected = {ln.split()[1] for ln in lines if ln.startswith("L>* ")}
    return "\n".join(ln for ln in lines if not (ln.startswith("L * ") and ln.split()[2] in selected))


@pytest.mark.parametrize(("scenario", "capture"), CASES, ids=[f"{n}:{c['device']}:{c['command']}" for n, c in CASES])
def test_matches_real(scenario: str, capture: dict) -> None:
    t = _store(REAL["scenarios"][scenario]["configs"])
    got = _show(t, capture["device"], capture["command"])
    want = capture["output"]
    if capture["command"].endswith('json"'):
        assert _normalize_json(got) == _normalize_json(want)
    else:
        want = _drop_stale_local(want) if "show ip route" in capture["command"] else want
        assert _normalize(got) == _normalize(want)


@pytest.mark.parametrize("line", list(REAL["errors"]))
def test_config_errors_match_real(line: str) -> None:
    t = _store(REAL["scenarios"]["base"]["configs"])
    ex = Executor(t, None)  # type: ignore[arg-type]
    r = asyncio.run(ex.execute([{"device": "R1", "mode": "config", "commands": [line]}]))[0]
    want = _normalize(REAL["errors"][line].split("[edit]")[0])
    if "nbma" in line:
        # VyOS accepts non-broadcast and point-to-multipoint; nbma is a typo.
        assert want in _normalize(r.results[0].output)
    else:
        assert want in _normalize(r.results[0].output)


# ---- behaviour the captures can't show (real routers depend on timing) ----

BASE = REAL["scenarios"]["base"]["configs"]


def _with(**changes: list[str]) -> dict[str, list[str]]:
    """The base lab with lines added to some routers; a line starting
    "-" removes every base line that starts with the rest."""
    cfg = {k: list(v) for k, v in BASE.items()}
    for dev, lines in changes.items():
        for line in lines:
            if line.startswith("-"):
                cfg[dev] = [x for x in cfg[dev] if not x.startswith(line[1:])]
            else:
                cfg[dev].append(line)
    return cfg


def _routes(t: TopologyStore, dev: str) -> dict[str, str]:
    """prefix → the first line FRR prints for it."""
    out: dict[str, str] = {}
    for line in _show(t, dev, "show ip route").splitlines():
        m = re.match(r"^(\S{1,3})\s+(\d+\.\d+\.\d+\.\d+/\d+)", line)
        if m and m.group(2) not in out and m.group(1).startswith("O"):
            out[m.group(2)] = line
    return out


def _neighbors(t: TopologyStore, dev: str) -> list[tuple[str, str, str]]:
    """(neighbour router ID, state, our interface)."""
    return [
        (m.group(1), m.group(2), m.group(3))
        for m in re.finditer(r"^(\S+)\s+\d+ (\S+)\s+\S+\s+\S+ \S+\s+(\w+):", _show(t, dev, "show ip ospf neighbor"), re.M)
    ]


def test_a_duplicate_router_id_blocks_the_adjacency() -> None:
    t = _store(_with(R4=["-set protocols ospf parameters router-id", "set protocols ospf parameters router-id 1.1.1.1"]))
    assert all(rid != "1.1.1.1" for rid, _, _ in _neighbors(t, "R4"))
    assert "1.1.1.1" in _show(t, "R4", "show ip ospf")


def test_without_a_dr_candidate_routers_stay_2way_and_route_around() -> None:
    t = _store(_with(R1=["set protocols ospf interface eth3 priority 0"], R2=["set protocols ospf interface eth3 priority 0"],
                     R4=["set protocols ospf interface eth3 priority 0"]))
    assert {(rid, st) for rid, st, i in _neighbors(t, "R1") if i == "eth3"} == {("2.2.2.2", "2-Way/DROther"), ("4.4.4.4", "2-Way/DROther")}
    assert "via 10.0.12.2, eth0" in _routes(t, "R1")["2.2.2.2/32"]
    assert "4.4.4.4/32" not in _routes(t, "R1")  # its only links: an MTU mismatch, a passive one, and SW2


def test_mtu_ignore_lets_the_adjacency_form() -> None:
    t = _store(_with(R1=["set protocols ospf interface eth1 mtu-ignore"], R4=["set protocols ospf interface eth0 mtu-ignore"]))
    assert ("4.4.4.4", "Full/DR", "eth1") in _neighbors(t, "R1")


def test_a_stub_area_gets_a_default_and_no_externals() -> None:
    t = _store(_with(R2=["set protocols ospf area 1 area-type stub"], R3=["set protocols ospf area 1 area-type stub"]))
    routes = _routes(t, "R3")
    assert routes["0.0.0.0/0"].startswith("O>* 0.0.0.0/0 [110/2]")  # the ABR's summary, not R1's external
    assert "192.168.44.0/24" not in routes and "1.1.1.1/32" in routes
    assert "192.168.33.0/24" not in _routes(t, "R1")  # an ASBR in a stub area can't export


def test_nssa_externals_reach_the_backbone() -> None:
    t = _store(_with(R2=["set protocols ospf area 1 area-type nssa"], R3=["set protocols ospf area 1 area-type nssa"]))
    assert "192.168.33.0/24" in _routes(t, "R1")
    assert "192.168.44.0/24" not in _routes(t, "R3")  # type 5s stay out of an NSSA
    assert "(NSSA)" in _show(t, "R3", "show ip ospf")


def test_the_router_id_defaults_to_the_highest_loopback() -> None:
    t = _store(_with(R1=["-set protocols ospf parameters router-id", "set interfaces loopback lo address 9.9.9.9/32"]))
    assert " Router ID: 9.9.9.9" in _show(t, "R1", "show ip ospf")


def test_redistribute_connected() -> None:
    t = _store(_with(R4=["set interfaces ethernet eth4 address 192.168.40.1/24", "set protocols ospf redistribute connected"]))
    assert "192.168.40.0/24" not in _routes(t, "R1")  # R4 has no eth4 (four NICs): nothing to export
    t = _store(_with(R4=["set protocols ospf redistribute connected"]))
    assert "10.0.34.0/30" in _routes(t, "R1")  # intra-area still wins over the external copy


def test_a_passive_interface_advertises_but_forms_no_adjacency() -> None:
    t = _store(BASE)
    assert all(i != "eth2" for _, _, i in _neighbors(t, "R2"))
    assert "No Hellos (Passive interface)" in _show(t, "R4", "show ip ospf interface")


def test_ospf_beyond_the_model_is_stored_but_not_simulated() -> None:
    t = _store(BASE)
    assert _show(t, "R1", "show ip ospf database").startswith("% [simulated] command not supported")
    ex = Executor(t, None)  # type: ignore[arg-type]
    r = asyncio.run(ex.execute([{"device": "R1", "mode": "config",
                                 "commands": ["set protocols ospf area 0 authentication md5", "commit"]}]))[0]
    assert r.ok and "set protocols ospf area 0 authentication 'md5'" in r.sim_config
    assert "stored without simulated behaviour" in r.results[0].output


def test_interface_listings_show_the_configured_mtu() -> None:
    # The State check reads MTUs from these to explain a stuck adjacency.
    t = _store(BASE)
    assert re.search(r"^eth0\s+10\.0\.14\.2/30\s+\S+\s+default\s+1400\s", _show(t, "R4", "show interfaces"), re.M)
    eth0 = next(i for i in json.loads(_show(t, "R4", "ip -j addr show")) if i["ifname"] == "eth0")
    assert eth0["mtu"] == 1400
