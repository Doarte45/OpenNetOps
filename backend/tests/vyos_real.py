"""Real VyOS captures and how the Simulator's output is compared with them.

Captures live in app/src/stateCheck/fixtures/vyos-real/<scenario>/, written
by backend/scripts/capture/capture_vyos.py from the scenario's scenario.toml.
Values that differ on every run (MACs, ages, timings) are blanked out of
both sides by `normalize`, the one place such fields are declared.
"""

from __future__ import annotations

import json
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from opennetops_backend import sim
from opennetops_backend.topology import TopologyStore

REAL = Path(__file__).resolve().parents[2] / "app/src/stateCheck/fixtures/vyos-real"

_MAC = re.compile(r"\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b")


def normalize(text: str) -> str:
    """Drop what legitimately differs: MAC addresses (and the IPv6
    link-local addresses made from them), the login's password hash,
    timings, route ages, and the `[edit]` lines between configuration
    commands."""
    text = text.replace("\r", "")
    text = _MAC.sub("<mac>", text)
    # The image's password hash (the Simulator shows a placeholder).
    text = re.sub(r"(encrypted-password '?)\$6\$[^\s']+", r"\1<hash>", text)
    text = re.sub(r"\b\d\d:\d\d:\d\d\b", "<age>", text)
    text = re.sub(r"time=[\d.]+ ms", "time=<t> ms", text)
    text = re.sub(r"rtt min/avg/max/mdev = \S+ ms", "rtt <t>", text)
    text = re.sub(r"\d+\.\d+ ms", "<t> ms", text)
    lines = [line.rstrip() for line in text.strip("\n").splitlines() if line.strip() != "[edit]"]
    return "\n".join(lines).strip("\n")


def normalize_ip_json(text: str) -> list:
    data = json.loads(text)
    for i in data:
        i.pop("address", None)
        for a in i["addr_info"]:
            if a["family"] == "inet6" and a["local"].startswith("fe80:"):
                a["local"] = "<link-local>"
    return data


def same(command: str, got: str, want: str) -> bool:
    if command.startswith("ip -j"):
        try:
            return normalize_ip_json(got) == normalize_ip_json(want)
        except (ValueError, KeyError):
            return False
    return normalize(got) == normalize(want)


def slug(command: str) -> str:
    """A capture's file-name stem for a command (as capture_vyos.py names it)."""
    return re.sub(r"[ |\"']+", "_", command.strip()).strip("_")


@dataclass(frozen=True)
class Check:
    """One captured output and the command that produced it."""

    id: str
    scenario: str
    device: str
    command: str
    want: str
    session: int = -1  # index into sessions.json rows, -1 for op-mode captures


def scenarios() -> list[str]:
    return sorted(p.parent.name for p in REAL.glob("*/scenario.toml"))


def spec(scenario: str) -> dict[str, Any]:
    return tomllib.loads((REAL / scenario / "scenario.toml").read_text())


def checks(scenario: str) -> list[Check]:
    s, folder, out = spec(scenario), REAL / scenario, []
    for cap in s.get("capture", []):
        for command in cap["commands"]:
            path = folder / f"{cap['device']}__{slug(command)}.txt"
            if path.exists():
                out.append(Check(f"{scenario}/{path.stem}", scenario, cap["device"], command, path.read_text()))
    sessions = folder / "sessions.json"
    if sessions.exists():
        for i, (device, command, output) in enumerate(json.loads(sessions.read_text())):
            out.append(Check(f"{scenario}/session/{i}:{device}:{command}", scenario, device, command, output, i))
    return out


def store(scenario: str) -> TopologyStore:
    s = spec(scenario)
    nodes = [
        {"node_id": n["name"], "name": n["name"],
         "netops": {"vendor": "vyos", "simulated": True, "sim_config": list(n.get("config", []))}}
        for n in s.get("node", [])
    ]
    links = []
    for link in s.get("link", []):
        (a, ia), (b, ib) = (link["a"].split(":"), link["b"].split(":"))
        links.append({"source": a, "target": b, "source_interface": ia, "target_interface": ib})
    t = TopologyStore()
    t.load({"topology": {"nodes": nodes, "links": links}})
    return t


def world(scenario: str) -> sim.World:
    t = store(scenario)
    return sim.world_from_topology(t.list(), t.raw())


def run_checks(scenario: str) -> dict[str, tuple[str, str]]:
    """Every check of a scenario: id -> (what the Simulator printed, what
    VyOS printed). Sessions replay line by line in a Terminal session, as
    the capture typed them, starting with `configure`."""
    w = world(scenario)
    results: dict[str, tuple[str, str]] = {}
    states: dict[str, dict[str, Any]] = {}
    for c in checks(scenario):
        if c.session < 0:
            got = sim.run_batch(w, c.device, "show", [c.command]).outputs[0][1]
        else:
            if c.device not in states:
                states[c.device] = sim.run_line(w, c.device, {}, "configure").state
            r = sim.run_line(w, c.device, states[c.device], c.command)
            states[c.device] = r.state
            if r.config is not None:
                w = w.with_tree(c.device, w.front_end(c.device).load(r.config))
            got = r.output
        results[c.id] = (got, c.want)
    return results
