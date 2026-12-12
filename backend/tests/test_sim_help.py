"""Help on Simulated devices: every simulated Vendor must have it, it lists
only commands the Simulator answers, and it reads like the real device's.

tests/fixtures/help-real.json holds help captured from real VPCS 0.8.4 and
VyOS 2026.02 on GNS3 (VyOS: what the `?` key printed after each line).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from opennetops_backend import sim
from opennetops_backend.sim.help import MORE, commands
from opennetops_backend.sim.network import Port
from opennetops_backend.sim.vyos_help import HELP_HINT, completions

REAL = json.loads((Path(__file__).parent / "fixtures/help-real.json").read_text())
DEVICE = {"vyos": "R1", "vpcs": "PC1", "cisco_ios": "C1"}
# What the Simulator says about a command it doesn't answer.
REFUSALS = ("not supported", "Bad command", "Invalid command", "nothing simulated", "Invalid input")


def _world() -> sim.World:
    nodes = {
        "R1": sim.SimNode("R1", "vyos", ("set interfaces ethernet eth0 address '10.0.0.1/24'",)),
        "PC1": sim.SimNode("PC1", "vpcs", ("ip 10.0.0.5 10.0.0.1 24",)),
        "C1": sim.SimNode(
            "C1", "cisco_ios",
            ("ip domain name lab.local", "interface FastEthernet0/0", " ip address 10.0.0.1 255.255.255.0", "router ospf 1"),
        ),
    }
    links: list[tuple[Port, Port]] = [(("R1", "eth0"), ("PC1", "eth0")), (("C1", "FastEthernet0/0"), ("R1", "eth1"))]
    return sim.World(nodes, links)


def test_every_simulated_vendor_has_help() -> None:
    assert set(DEVICE) == set(sim.SIMULATED_VENDORS), "add the new Vendor to DEVICE and _world"
    for vendor in sim.SIMULATED_VENDORS:
        help_ = getattr(sim.FRONT_ENDS[vendor], "HELP", None)
        assert help_, f"{vendor}'s front end declares no HELP (see sim/help.py)"


LISTED = [
    (vendor, mode, line)
    for vendor in sorted(sim.SIMULATED_VENDORS)
    for mode, (tree, _) in getattr(sim.FRONT_ENDS[vendor], "HELP", {}).items()
    for line in commands(tree)
]


@pytest.mark.parametrize(("vendor", "mode", "line"), LISTED)
def test_help_lists_only_simulated_commands(vendor: str, mode: str, line: str) -> None:
    _, state = sim.FRONT_ENDS[vendor].HELP[mode]
    out = sim.run_line(_world(), DEVICE[vendor], dict(state), line).output
    assert not any(r in out for r in REFUSALS), f"help lists `{line}` but the Simulator answers:\n{out}"


# ---- VPCS --------------------------------------------------------------------


def _vpcs(line: str) -> str:
    return sim.run_line(_world(), "PC1", {}, line).output


@pytest.mark.parametrize("line", ["?", "help", "help ip"])
def test_vpcs_help_lists_commands(line: str) -> None:
    out = _vpcs(line)
    assert "\x1b[1mping\x1b[0m \x1b[4mHOST\x1b[0m [\x1b[4mOPTION\x1b[0m ...]   Ping" in out
    assert out.rstrip().endswith(MORE)


def test_vpcs_help_rows_read_like_real_vpcs() -> None:
    """Rows the Simulator keeps as VPCS prints them match the capture."""
    real = REAL["vpcs"]["?"]
    for row in _vpcs("?").splitlines():
        if row.startswith("\x1b[1m") and not row.startswith(("\x1b[1mclear", "\x1b[1mping", "\x1b[1msave")):
            assert row in real.splitlines(), row


@pytest.mark.parametrize("line", ["ip ?", "ip", "show ip ?", "ping ?", "ping 10.0.0.1 ?", "trace ?"])
def test_vpcs_command_syntax(line: str) -> None:
    cmd = line.split()[0] if line != "show ip ?" else "show ip"
    assert _vpcs(line).startswith(f"\n\x1b[1m{cmd}\x1b[0m")


def test_vpcs_help_in_an_operation_is_plain_text() -> None:
    res = sim.run_batch(_world(), "PC1", "show", ["?", "ping ?"])
    assert all("\x1b" not in out for _, out in res.outputs)
    assert "ping HOST [OPTION ...]   Ping HOST with ICMP" in res.outputs[0][1]


def test_vpcs_unknown_command_still_points_at_help() -> None:
    assert _vpcs("foo ?") == 'Bad command: "foo ?". Use ? for help.'


# ---- VyOS ---------------------------------------------------------------------


def _rows(text: str) -> dict[str, tuple[str, str]]:
    """A completion list's rows by word: (the row, its description). In a
    list a row with no description shares the one above it."""
    rows: dict[str, tuple[str, str]] = {}
    desc = ""
    for row in text.splitlines():
        if not row.startswith(" ") or not row.strip():
            continue
        word, tab, rest = row[3:].partition("\t") if row[2] == " " and row[:2] != "  " else row[2:].partition("\t")
        desc = rest.lstrip("\t") if tab else desc
        rows[word.strip() or "(blank)"] = (row, desc)
    return rows


# The Device the VyOS help was captured on: a fresh VyOS with four NICs.
VYOS_AS_CAPTURED = sim.World(
    {"R1": sim.SimNode("R1", "vyos", ("set system host-name 'vyos'",))},
    [(("R1", f"eth{i}"), (f"X{i}", "eth0")) for i in range(4)],
)


@pytest.mark.parametrize(
    ("mode", "query"), [(m, q) for m in ("op", "config") for q in REAL["vyos"][m]]
)
def test_vyos_completions_read_like_real_vyos(mode: str, query: str) -> None:
    """Every row `?` lists is a row real VyOS lists after the same line,
    with the same description; where both print it, the very same row."""
    _, state = sim.FRONT_ENDS["vyos"].HELP[mode]
    ours = sim.complete(VYOS_AS_CAPTURED, "R1", dict(state), query[:-1])
    if ours.startswith("% [simulated]"):
        return  # nothing after this line is simulated
    real = _rows(REAL["vyos"][mode][query])
    for word, (row, desc) in _rows(ours).items():
        if word == "<Enter>" and word not in real:
            continue  # the Simulator runs the line, though VyOS lists more
        assert word in real, f"after `{query}`: {row!r} is not one of\n" + "\n".join(r for r, _ in real.values())
        real_row, real_desc = real[word]
        assert desc == real_desc, f"after `{query}`: {row!r} but VyOS says {real_row!r}"
        if "\t" in row and "\t" in real_row and real_row.rstrip("\t") == real_row:
            assert row == real_row


def test_vyos_question_mark_at_the_top_says_more_is_coming() -> None:
    assert MORE in completions("", config=False)
    assert MORE in completions("", config=True)
    assert MORE not in completions("show ", config=False)


@pytest.mark.parametrize(
    ("line", "listed"),
    [
        ("show ip ", ["ospf", "route"]),
        ("show ip r", ["route"]),
        ("ping 10.0.0.1 ", ["<Enter>", "count", "deadline", "interval", "size", "source-address"]),
    ],
)
def test_vyos_completions(line: str, listed: list[str]) -> None:
    assert list(_rows(completions(line, config=False))) == listed


def test_vyos_help_in_an_operation() -> None:
    res = sim.run_batch(_world(), "R1", "show", ["help", "show ip route ?"])
    assert res.outputs[0][1] == HELP_HINT
    assert "connected" in res.outputs[1][1]


def test_vyos_help_in_a_terminal_session() -> None:
    w = _world()
    assert sim.run_line(w, "R1", {}, "help").output == HELP_HINT
    assert sim.complete(w, "R1", {"config": True}, "set ").startswith("Possible completions:\n > interfaces")
    assert sim.complete(w, "PC1", {}, "show ") == ""
