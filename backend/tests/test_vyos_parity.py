"""Parity with real VyOS, as a ratchet.

Every captured output under app/src/stateCheck/fixtures/vyos-real/*/ (see
vyos_real.py) is replayed on the Simulator. Outputs known not to match yet
are listed in fixtures/vyos-parity-baseline.json; any other mismatch fails,
and so does a listed one that now matches (take it off the list). The
baseline's `simulated_leaves` (grammar leaves the Simulator gives behaviour
to) may only go up.

    ONOPS_PARITY_TIGHTEN=1 pytest tests/test_vyos_parity.py

rewrites the baseline after an improvement: it drops fixed mismatches and
raises `simulated_leaves`, never the reverse.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from opennetops_backend.sim import vyos_grammar
from opennetops_backend.sim.vyos_config import SCHEMA, Tag, Val
from tests import vyos_real

BASELINE = Path(__file__).parent / "fixtures/vyos-parity-baseline.json"


def _results() -> dict[str, tuple[str, str, str]]:
    out = {}
    for scenario in vyos_real.scenarios():
        cmds = {c.id: c.command for c in vyos_real.checks(scenario)}
        for cid, (got, want) in vyos_real.run_checks(scenario).items():
            out[cid] = (cmds[cid], got, want)
    return out


def simulated_leaves() -> tuple[int, int]:
    """(grammar leaves SCHEMA covers, all grammar leaves)."""
    covered = {" ".join("*" if isinstance(t, Tag) else t for t in p if not isinstance(t, Val)) for p in SCHEMA}
    total = 0

    def walk(node: dict) -> None:
        nonlocal total
        if node.get("k") == "l":
            total += 1
        for c in node.get("c", {}).values():
            walk(c)

    walk(vyos_grammar.root())
    return len(covered), total


def test_captured_output_matches_real_vyos() -> None:
    baseline = json.loads(BASELINE.read_text())
    known = set(baseline["mismatches"])
    results = _results()
    mismatched = {cid for cid, (cmd, got, want) in results.items() if not vyos_real.same(cmd, got, want)}
    new = sorted(mismatched - known)
    fixed = sorted(known & (set(results) - mismatched))
    gone = sorted(known - set(results))
    leaves, total = simulated_leaves()
    print(f"\nVyOS parity: {len(results) - len(mismatched)}/{len(results)} captured outputs match; "
          f"{leaves}/{total} grammar leaves simulated")
    if os.environ.get("ONOPS_PARITY_TIGHTEN"):
        baseline["mismatches"] = sorted(known & mismatched)
        baseline["simulated_leaves"] = max(baseline["simulated_leaves"], leaves)
        BASELINE.write_text(json.dumps(baseline, indent=2) + "\n")
        fixed = gone = []
    detail = "\n\n".join(
        f"{cid}\n--- simulator\n{vyos_real.normalize(results[cid][1])}\n--- real\n{vyos_real.normalize(results[cid][2])}"
        for cid in new[:5]
    )
    assert not new, f"{len(new)} captured outputs no longer match real VyOS:\n\n{detail}"
    assert not fixed and not gone, (
        f"now matching or no longer captured: {fixed + gone}; "
        "run with ONOPS_PARITY_TIGHTEN=1 to take them off the baseline"
    )
    assert leaves >= baseline["simulated_leaves"], (
        f"simulated grammar leaves dropped from {baseline['simulated_leaves']} to {leaves}"
    )


@pytest.mark.parametrize("scenario", vyos_real.scenarios())
def test_every_scenario_has_captures(scenario: str) -> None:
    assert vyos_real.checks(scenario), f"{scenario}: run backend/scripts/capture/capture_vyos.py {scenario}"
