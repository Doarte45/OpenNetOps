"""Capture real VyOS output for a scenario, on a throwaway GNS3 lab.

    backend/.venv/bin/python backend/scripts/capture/capture_vyos.py <scenario>

A scenario is app/src/stateCheck/fixtures/vyos-real/<scenario>/scenario.toml:

    settle = 5                     # seconds to wait after configuring
    [[node]]
    name = "R1"
    config = ["set interfaces ethernet eth0 address '10.0.12.1/30'", ...]
    [[link]]
    a = "R1:eth0"
    b = "R2:eth0"
    [[capture]]                    # op-mode commands, one file each
    device = "R1"
    commands = ["show interfaces", "show ip route"]
    [[session]]                    # a configuration session, line by line
    device = "R2"
    commands = ["set system host-name 'bad name'", "commit", "exit discard"]

Each `capture` command is written to `<device>__<command>.txt` (spaces and
`|`, `"` turned into `_`, as the older captures are named); each `session` is
appended to `sessions.json` as [device, command, output] rows. meta.json
records the image and the capture date. The lab is deleted afterwards.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
import tomllib
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[1])]

from gns3lab import LabError, lab, open_vyos  # noqa: E402

from opennetops_backend.sim.vyos_config import PASSWORD_HASH  # noqa: E402

FIXTURES = HERE.parents[2] / "app/src/stateCheck/fixtures/vyos-real"
_PROMPT = re.compile(r"\n?\S+@\S+[#$:]\s*$")
_ETH = re.compile(r"eth(\d+)")
OP_PROMPT = r"\S+@\S+:~\$\s*$"
CONFIG_PROMPT = r"\S+@\S+#\s*$"


def slug(command: str) -> str:
    """A capture's file-name stem for a command."""
    return re.sub(r"[ |\"']+", "_", command.strip()).strip("_")


# The login's password hash is the lab's password, crackable: never commit it.
_HASH = re.compile(r"\$6\$[^\s'\"]+")


def _clean(text: str) -> str:
    """Output without the prompt that ends it, the terminal's CRs and the
    password hash (replaced by the Simulator's placeholder)."""
    return _HASH.sub(PASSWORD_HASH, _PROMPT.sub("", text.replace("\r", "")))


def _port(end: str) -> tuple[str, int]:
    node, _, iface = end.partition(":")
    m = _ETH.fullmatch(iface)
    if not m:
        raise SystemExit(f"link end {end!r}: expected <node>:eth<N>")
    return node, int(m.group(1))


def configure(conn: Any, lines: list[str]) -> None:
    conn.config_mode()
    for line in lines:
        conn.send_command(line, expect_string=CONFIG_PROMPT, read_timeout=60)
    # A commit can print progress ("Updating GeoIP...") long before it ends:
    # wait for the configuration prompt itself.
    out = conn.send_command("commit", expect_string=CONFIG_PROMPT, read_timeout=300)
    if "fail" in out.lower():
        raise LabError(f"commit failed while configuring: {out.strip()}")
    conn.exit_config_mode()
    if conn.check_config_mode():
        raise LabError("still in configuration mode after `exit`")


def run(scenario: str) -> None:
    folder = FIXTURES / scenario
    spec = tomllib.loads((folder / "scenario.toml").read_text())
    nodes = spec.get("node", [])
    with lab(f"onops-capture-{scenario}") as L:
        for i, n in enumerate(nodes):
            L.add(n["name"], n.get("template", "VyOS"), x=i * 150)
        for link in spec.get("link", []):
            (a, ap), (b, bp) = _port(link["a"]), _port(link["b"])
            L.link(a, ap, b, bp)
        L.start_all()
        conns = {n["name"]: open_vyos(L, n["name"]) for n in nodes}
        for n in nodes:
            configure(conns[n["name"]], n.get("config", []))
        time.sleep(spec.get("settle", 5))
        for cap in spec.get("capture", []):
            conn = conns[cap["device"]]
            for command in cap["commands"]:
                out = conn.send_command(command, expect_string=OP_PROMPT, read_timeout=120, strip_prompt=False)
                (folder / f"{cap['device']}__{slug(command)}.txt").write_text(_clean(out))
        rows: list[list[str]] = []
        for sess in spec.get("session", []):
            conn = conns[sess["device"]]
            conn.write_channel("configure\r")
            conn.read_until_pattern(r"#\s*$", read_timeout=20)
            for command in sess["commands"]:
                out = conn.send_command(command, expect_string=CONFIG_PROMPT, read_timeout=300, strip_prompt=False)
                rows.append([sess["device"], command, _clean(out)])
            if conn.check_config_mode():
                conn.send_command_timing("exit discard", read_timeout=20)
        if rows:
            (folder / "sessions.json").write_text(json.dumps(rows, indent=1) + "\n")
        version = conns[nodes[0]["name"]].send_command_timing("show version", read_timeout=30)
    image = re.search(r"Version:\s+VyOS (\S+)", version)
    meta = {"vyos_image": image.group(1) if image else "?", "captured": dt.date.today().isoformat()}
    (folder / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"captured {scenario} -> {folder}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Capture real VyOS output for a scenario.")
    ap.add_argument("scenario", help="a folder under app/src/stateCheck/fixtures/vyos-real with scenario.toml")
    args = ap.parse_args()
    try:
        run(args.scenario)
    except LabError as e:
        raise SystemExit(f"lab problem (tell the user; don't troubleshoot): {e}") from None


if __name__ == "__main__":
    main()
