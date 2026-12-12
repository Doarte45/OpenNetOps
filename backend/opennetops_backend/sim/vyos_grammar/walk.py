# SPDX-License-Identifier: GPL-2.0-or-later
# Derived from vyos-1x (https://github.com/vyos/vyos-1x),
# Copyright VyOS maintainers and contributors. See NOTICE.md.
"""Walking a configuration path through VyOS's grammar: which word is a
node's name, a tag node's value or a leaf's value, and VyOS's own error when
the path or a value is refused."""

from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Optional

from . import ROOT, child
from .validators import run as run_validator

Node = dict[str, Any]


@dataclass(frozen=True)
class Step:
    word: str
    node: Node
    # "name": a node's own name; "tag": a tag node's value; "value": a leaf's value.
    role: str


class PathError(Exception):
    """A path VyOS refuses. `message` is what VyOS prints between the
    command and `[edit]` (without the leading newline), `summary` one line."""

    def __init__(self, message: str, summary: str) -> None:
        super().__init__(summary)
        self.message = message
        self.summary = summary


def _invalid_path(path: tuple[str, ...], bad: int, verb: str) -> PathError:
    """VyOS names the words up to the one it refuses, that one in brackets."""
    shown = " ".join(path[:bad] + (f"[{path[bad]}]",))
    return PathError(
        f"  Configuration path: {shown} is not valid\n  {verb.capitalize()} failed",
        f"Configuration path: {shown} is not valid",
    )


QUOTE_ERROR = "Cannot use the single quote (') character in a value string"


@lru_cache(maxsize=4096)
def _regex(pattern: str) -> Optional[re.Pattern[str]]:
    try:
        return re.compile(pattern)
    except re.error:
        return None


def _passes(con: dict[str, Any], value: str, messages: list[str]) -> bool:
    """Whether a value meets one constraint (any regex or validator)."""
    ok = False
    for pattern in con.get("r", []):
        rx = _regex(pattern)
        if rx is None or rx.fullmatch(value):
            ok = True
    for name, arg in con.get("x", []):
        if ok:
            break
        passed, msg = run_validator(name, arg, value)
        if passed:
            ok = True
        elif msg:
            messages.append(msg)
    return ok


def check_value(node: Node, value: str) -> Optional[str]:
    """None if VyOS accepts `value` for this node, else its error text (the
    lines between the command and `Set failed`)."""
    messages: list[str] = []
    ok = True
    if "r" in node or "x" in node:
        ok = _passes(node, value, messages)
    for group in node.get("g", []):
        if not _passes(group, value, messages):
            ok = False
    if ok:
        return None
    # validate-value prints the validators' complaints last-first, each
    # line indented, a blank line after each.
    lead = "".join("".join(f"  {line}\n" for line in m.splitlines()) + "  \n" for m in reversed(messages))
    return f"{lead}  \n  \n  {node.get('e') or 'Invalid value'}\n  Value validation failed"


def resolve(path: tuple[str, ...], verb: str = "set") -> list[Step]:
    """The steps of `path`. Raises PathError as VyOS would refuse it. A path
    may stop at a node or a tag (creating it empty); a leaf needs its value
    unless it is valueless. Values are only checked for `set`, after the
    path's shape."""
    if not path and verb == "set":
        raise PathError("  Need to specify the config node to set\n  Set failed", "Need to specify the config node to set")
    steps: list[Step] = []
    node: Node = ROOT
    i = 0
    while i < len(path):
        word = path[i]
        nxt = child(node, word)
        if nxt is None:
            raise _invalid_path(path, i, verb)
        steps.append(Step(word, nxt, "name"))
        i += 1
        node = nxt
        kind = nxt["k"]
        if kind == "t" and i < len(path):
            steps.append(Step(path[i], nxt, "tag"))
            i += 1
        elif kind == "t" and verb == "set":
            raise _needs_value(path)
        elif kind == "l":
            if i == len(path):
                if not nxt.get("v") and verb == "set":
                    raise _needs_value(path)
                break
            if nxt.get("v"):
                raise _invalid_path(path, i, verb)
            steps.append(Step(path[i], nxt, "value"))
            i += 1
            if i < len(path):
                raise _invalid_path(path, i, verb)
    # The path's shape is checked first, then its values in order.
    for step in steps if verb == "set" else ():
        err = _value_error(step.node, step.word) if step.role != "name" else None
        if err:
            raise PathError(f"{err}\n  Set failed", err.strip().splitlines()[0].strip())
    return steps


def _value_error(node: Node, value: str) -> Optional[str]:
    if "'" in value:
        return f"  {QUOTE_ERROR}\n  Value validation failed"
    return check_value(node, value)


def _needs_value(path: tuple[str, ...]) -> PathError:
    shown = " ".join(path)
    return PathError(
        f"  Configuration path: [{shown}] requires a value\n  Set failed",
        f"Configuration path: [{shown}] requires a value",
    )
