# SPDX-License-Identifier: GPL-2.0-or-later
# Derived from vyos-1x (https://github.com/vyos/vyos-1x),
# Copyright VyOS maintainers and contributors. See NOTICE.md.
"""VyOS's own configuration grammar, generated from vyos-1x's XML interface
definitions at the commit the lab's VyOS image runs (see meta.json and
backend/scripts/grammar/generate_vyos_grammar.py for the encoding).

`lookup` walks a path through it: every valid VyOS path is accepted here,
whether or not the Simulator gives it any behaviour.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent


@lru_cache(maxsize=1)
def meta() -> dict[str, Any]:
    return json.loads((HERE / "meta.json").read_text())


@lru_cache(maxsize=None)
def _top(name: str) -> Optional[dict[str, Any]]:
    if name not in meta()["top"]:
        return None
    return json.loads((HERE / "config" / f"{name}.json").read_text())


def top_names() -> list[str]:
    return list(meta()["top"])


def root() -> dict[str, Any]:
    """The grammar's root as a node (loads every top-level file)."""
    return {"k": "n", "c": {n: _top(n) for n in top_names()}}


def child(node: dict[str, Any], name: str) -> Optional[dict[str, Any]]:
    """A named child of a node (the root is the node with key "root")."""
    if node.get("k") == "root":
        return _top(name)
    return node.get("c", {}).get(name)


ROOT: dict[str, Any] = {"k": "root"}


def children(node: dict[str, Any]) -> dict[str, dict[str, Any]]:
    if node.get("k") == "root":
        return {n: t for n in top_names() if (t := _top(n)) is not None}
    return node.get("c", {})


@dataclass(frozen=True)
class Step:
    """One word of a path, matched against the grammar."""

    word: str
    node: dict[str, Any]
    role: str  # "name": a node's own name; "tag": a tag node's value; "value": a leaf's value


def validators_in_use() -> set[tuple[str, str]]:
    """Every (validator, argument) pair the grammar uses."""
    found: set[tuple[str, str]] = set()

    def walk(node: dict[str, Any]) -> None:
        for name, arg in node.get("x", []):
            found.add((name, arg))
        for g in node.get("g", []):
            for name, arg in g.get("x", []):
                found.add((name, arg))
        for c in node.get("c", {}).values():
            walk(c)

    for name in top_names():
        top = _top(name)
        if top:
            walk(top)
    return found
