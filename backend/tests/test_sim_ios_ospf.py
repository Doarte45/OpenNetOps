"""OSPF on the simulated Cisco 7200: that it prints what the lab printed.
tests/fixtures/ios-ospf-real.json holds the captures: four 7200s and a
VyOS router in three areas (see its `about`). This suite builds the same
network in the Simulator, types the same scenarios on top, and compares
command by command."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.sim import ios
from tests.test_sim_ospf import _normalize as _normalize_frr

REAL = json.loads((Path(__file__).parent / "fixtures/ios-ospf-real.json").read_text())
ROUTERS = ("R1", "R2", "R3", "R4")

# Not modelled: the link-state database itself.
UNMODELLED = ("show ip ospf database", "show ip ospf border-routers")
# A new router ID waits for `clear ip ospf process` on IOS; the Simulator
# applies it at once (see test_a_new_router_id_applies_at_once), so the
# scenarios are replayed without it.
PENDING = "router-id 9.9.9.9"


def _norm(text: str) -> str:
    """Mask what the Simulator has no notion of: timers and ages, LSA
    counts and checksums, SPF runs, flood and retransmission counters, and
    the order IOS happens to list routing information sources in."""
    subs = [
        (r"\b\d\d:\d\d:\d\d(\.\d+)?\b", "<t>"),
        (r"0x[0-9A-F]{6}\b", "<sum>"),
        (r"(Number of [\w ]*LSA) \d+", r"\1 <n>"),
        (r"executed \d+ times", "executed <n> times"),
        (r"(Last (flood|retransmission) scan (length|time) is) \d+( msec)?, maximum is \d+", r"\1 <n>"),
        (r"^(    Index) \d+/\d+", r"\1 <i>"),
        (r"number of retransmission \d+", "number of retransmission <n>"),
        (r"\d+ state changes", "<n> state changes"),
        (r"Current configuration : \d+ bytes", "Current configuration : <n> bytes"),
        (r"! Last configuration change at .*\n!\n", ""),
        # A simulated console opens in user EXEC.
        (r"^ privilege level 15\n", ""),
    ]
    for pattern, repl in subs:
        text = re.sub(pattern, repl, text, flags=re.M)
    lines = [ln.rstrip() for ln in text.strip("\n").split("\n")]
    return "\n".join(_sort_sources(lines))


def _sort_sources(lines: list[str]) -> list[str]:
    """`show ip protocols` lists its information sources in no stable
    order, sometimes with the router itself: compare them sorted, without
    the router's own ID."""
    if "  Routing Information Sources:" not in lines:
        return lines
    rid = next(ln.split()[-1] for ln in lines if ln.startswith("  Router ID "))
    start = lines.index("  Routing Information Sources:") + 2
    end = next(i for i in range(start, len(lines)) if not lines[i].startswith("    "))
    rows = sorted(ln for ln in lines[start:end] if ln.split()[0] != rid)
    return lines[:start] + rows + lines[end:]


def _world() -> sim.World:
    nodes = {r: sim.SimNode(r, "cisco_ios", ()) for r in ROUTERS}
    nodes["V1"] = sim.SimNode("V1", "vyos", ())
    links = [((a, ia), (b, ib)) for a, ia, b, ib in REAL["links"]]
    world = sim.World(nodes, links, frozenset({"SW1"}))
    for r in [*ROUTERS, "V1"]:
        world = _type(world, r, REAL["configs"][r])
    return world


def _type(world: sim.World, device: str, lines: list[str]) -> sim.World:
    lines = [ln for ln in lines if ln.strip() != PENDING]
    if world.vendor(device) == "vyos":
        lines = [*lines, "commit"]
    res = sim.run_batch(world, device, "config", lines)
    assert res.ok, res.outputs
    if res.config is None:  # nothing changed (a port bounced, say)
        return world
    return world.with_tree(device, sim.FRONT_ENDS[world.vendor(device)].load(res.config))


def _show(world: sim.World, device: str, cmd: str) -> str:
    return sim.run_batch(world, device, "show", [cmd]).outputs[0][1]


def _same(world: sim.World, device: str, cmd: str, real: str) -> None:
    got = _show(world, device, cmd)
    if device == "V1":
        assert _normalize_frr(got) == _normalize_frr(real), cmd
    else:
        assert _norm(got) == _norm(real), cmd


@pytest.fixture(scope="module")
def world() -> sim.World:
    return _world()


BASE = [(r, cmd) for r, shows in REAL["base"].items() for cmd in shows if cmd not in UNMODELLED]


@pytest.mark.parametrize(("device", "cmd"), BASE, ids=[f"{r}:{c}" for r, c in BASE])
def test_converged_network_matches_real(world: sim.World, device: str, cmd: str) -> None:
    _same(world, device, cmd, REAL["base"][device][cmd])


def _scenario_worlds() -> list[tuple[str, sim.World]]:
    world = _world()
    out = []
    for sc in REAL["scenarios"]:
        for device, lines in sc["config"].items():
            world = _type(world, device, lines)
        out.append((sc["name"], world))
    return out


@pytest.fixture(scope="module")
def scenario_worlds() -> dict[str, sim.World]:
    return dict(_scenario_worlds())


SCENARIOS = [
    (sc["name"], device, cmd)
    for sc in REAL["scenarios"]
    for device, shows in sc["show"].items()
    for cmd in shows
    if cmd not in UNMODELLED
]


@pytest.mark.parametrize(("name", "device", "cmd"), SCENARIOS, ids=[f"{n}:{d}:{c}" for n, d, c in SCENARIOS])
def test_scenarios_match_real(scenario_worlds: dict[str, sim.World], name: str, device: str, cmd: str) -> None:
    real = next(sc for sc in REAL["scenarios"] if sc["name"] == name)["show"][device][cmd]
    _same(scenario_worlds[name], device, cmd, real)


# ---- console transcripts ------------------------------------------------------------


def _skipped(line: str, raw: str, after: str) -> bool:
    """Transcript lines the Simulator answers differently on purpose: a
    second OSPF process (it models one), non-broadcast networks, the
    link-state database, and the `exit` that leaves the second process's
    mode."""
    if any(w in line or w in raw for w in ("ospf 2", "non-broadcast")) or line in UNMODELLED:
        return True
    return line == "exit" and after == "router ospf 2"


def _console(body: list[str], line: str, prompt: str) -> list[str]:
    """The capture typed ahead of the prompt, so in configuration modes IOS
    reprinted a refused line; the Simulator's caret sits under the line as
    typed after the prompt."""
    if prompt.startswith(("R2(config", "R1(config")) and body and body[0] == line:
        body = body[1:]
        if body and body[0].strip() == "^":
            body[0] = " " * len(prompt) + body[0]
    return body


def test_configuration_transcript_matches_real(scenario_worlds: dict[str, sim.World]) -> None:
    """R2's console after the last scenario: OSPF lines IOS refuses, and
    what the accepted ones leave in the configuration."""
    world = scenario_worlds[REAL["scenarios"][-1]["name"]]
    state: dict = {"mode": "exec"}
    prompt, last = "R2#", ""
    for line, raw in REAL["config_errors"]:
        if _skipped(line, raw, last):
            last = line
            continue
        last = line
        r = sim.run_line(world, "R2", state, line)
        state = r.state
        if r.config is not None:
            world = world.with_tree("R2", ios.load(r.config))
        _, *body, nxt = raw.split("\n")
        body = _console(body, line, prompt)
        assert _norm(r.output) == _norm("\n".join(body)), line
        assert r.prompt == nxt.strip(), line
        prompt = nxt.strip()


def _help_rows(text: str) -> dict[str, str]:
    rows = {}
    for line in text.split("\n"):
        m = re.match(r"^  (\S+)(?:\s{2,}(.*))?$", line)
        if m:
            rows[m.group(1)] = (m.group(2) or "").rstrip()
    return rows


def test_help_rows_are_real_ios(scenario_worlds: dict[str, sim.World]) -> None:
    """Every row `?` prints for OSPF lines is a row real IOS printed for the
    same line (it prints fewer: only what the Simulator models)."""
    world = scenario_worlds[REAL["scenarios"][-1]["name"]]
    state: dict = {"mode": "exec"}
    checked = 0
    for line, raw in REAL["help"]:
        if not line.endswith("?"):
            state = sim.run_line(world, "R2", state, line).state
            continue
        if line == "do ?":
            continue  # ambiguous on IOS, with the unmodelled domain-id and domain-tag
        text = line[:-1]
        got = sim.complete(world, "R2", state, text)
        real_body = raw.split("\n", 1)[1]
        if text and not text.endswith(" "):
            assert set(got.split()) <= set(real_body.split()), line
        else:
            real = _help_rows(real_body)
            for word, help_ in _help_rows(got).items():
                assert real.get(word) == help_, (line, word, help_)
        checked += 1
    assert checked > 60


# ---- configuration ----------------------------------------------------------------------


def test_stored_configuration_round_trips(scenario_worlds: dict[str, sim.World]) -> None:
    """What a Node keeps rebuilds the same OSPF, down to how each area was
    typed and the order the network statements went in."""
    for world in [_world(), *scenario_worlds.values()]:
        for r in ROUTERS:
            cfg = world.tree(r)
            stored = ios.dump(cfg)
            assert ios.load(stored) == cfg, r
            assert ios.dump(ios.load(stored)) == stored, r


def test_network_statements_are_stored_in_the_order_typed(world: sim.World) -> None:
    assert [ln for ln in ios.dump(world.tree("R3")) if ln.startswith(" network")] == [
        " network 10.0.0.0 0.0.0.255 area 0.0.0.0",
        " network 10.0.23.0 0.0.0.3 area 0.0.0.1",
        " network 3.3.3.3 0.0.0.0 area 0.0.0.1",
        " network 10.3.3.0 0.0.0.255 area 0.0.0.1",
        " network 10.33.33.0 0.0.0.255 area 0.0.0.1",
    ]


def test_a_new_router_id_applies_at_once(world: sim.World) -> None:
    """IOS waits for `clear ip ospf process`, which the Simulator has no
    use for: it says so, as IOS does, and uses the new ID straight away."""
    res = sim.run_batch(world, "R4", "config", ["router ospf 1", "router-id 9.9.9.9"])
    assert res.ok
    assert 'Reload or use "clear ip ospf process" command, for this to take effect' in res.outputs[0][1]
    w = world.with_tree("R4", ios.load(res.config))
    assert "with ID 9.9.9.9" in _show(w, "R4", "show ip ospf")
    assert "9.9.9.9" in _show(w, "R1", "show ip ospf neighbor")


def test_a_second_ospf_process_is_unsupported(world: sim.World) -> None:
    for lines in (["router ospf 2"], ["interface FastEthernet1/1", "ip ospf 2 area 0"]):
        res = sim.run_batch(world, "R2", "config", lines)
        assert not res.ok and res.config is None
        assert "% [simulated] command not supported" in res.outputs[0][1]


def test_without_ospf_the_show_commands_print_nothing() -> None:
    w = sim.World({"R1": sim.SimNode("R1", "cisco_ios", ())}, [])
    for cmd in ("show ip ospf", "show ip ospf neighbor", "show ip ospf interface brief", "show ip protocols"):
        assert _show(w, "R1", cmd) == "", cmd


def test_a_router_that_hears_nobody_elects_itself(world: sim.World) -> None:
    """On the shared segment, R4 with other hello timers hears no one: it is
    DR on its own, and the others elect among themselves without it."""
    w = _type(world, "R4", ["interface FastEthernet1/0", "ip ospf hello-interval 5"])
    assert "FastEthernet1/0" not in _show(w, "R4", "show ip ospf neighbor")
    assert "Fa1/0        1     0               10.0.0.4/24        10    DR    0/0" in _show(
        w, "R4", "show ip ospf interface brief"
    )
    r1 = _show(w, "R1", "show ip ospf neighbor")
    assert "4.4.4.4" not in r1
    assert "FULL/DR" in r1 and "FULL/BDR" in r1
