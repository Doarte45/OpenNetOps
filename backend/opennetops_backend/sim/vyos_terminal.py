"""A VyOS command line for a Terminal session, one line at a time.

The Simulator keeps no session of its own: the session's mode and the
`set`/`delete` lines not yet committed travel in `state`, and the candidate
configuration is rebuilt from the running one on every line. A commit applies
them to whatever the running configuration is by then, so an agent commit in
between is kept rather than overwritten.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Optional

from .vyos import UNSUPPORTED, _derived, commit_error, run_show
from .vyos_config import (
    ConfigError,
    ConfigTree,
    Unsupported,
    render_tree,
    split_command,
)
from .vyos_help import HELP_HINT, Context, completions

if TYPE_CHECKING:
    from . import World

State = dict[str, Any]


def _prompt(state: State) -> str:
    if state["config"]:
        return f"[edit]\nvyos@{state['host']}# "
    return f"vyos@{state['host']}:~$ "


def _candidate(running: ConfigTree, pending: list[str]) -> tuple[ConfigTree, list[str]]:
    """`running` with the pending lines applied, and the lines that still
    apply (one can stop applying when the running configuration changed)."""
    tree, kept = running.copy(), []
    for line in pending:
        try:
            _apply(tree, split_command(line))
        except (ConfigError, Unsupported):
            continue
        kept.append(line)
    return tree, kept


def _apply(tree: ConfigTree, words: list[str]) -> None:
    if words[0] == "set":
        tree.set(tuple(words[1:]))
    else:
        tree.delete(tuple(words[1:]))


def run_line(
    world: "World", device: str, state: State, line: str
) -> tuple[str, str, State, Optional[ConfigTree], bool]:
    """Answer one typed line: (output, next prompt, next state, the new
    running configuration if this line committed one, session closed)."""
    st: State = {
        "host": state.get("host") or world.tree(device).value(("system", "host-name")) or "vyos",
        "config": bool(state.get("config")),
        "pending": list(state.get("pending") or []),
    }
    out, committed, closed = "", None, False
    words = line.split()
    if not st["config"]:
        if words in (["configure"], ["conf"]):
            st["config"] = True
        elif words in (["exit"], ["logout"]):
            out, closed = "logout", True
        elif words:
            out = run_show(world, device, line)
        return out, _prompt(st), st, None, closed

    if words == ["help"]:
        return HELP_HINT, _prompt(st), st, None, False
    running = world.tree(device)
    candidate, st["pending"] = _candidate(running, st["pending"])
    if line.rstrip().endswith("?"):
        ctx = _context(world, device, candidate)
        return completions(line.rstrip()[:-1], True, ctx), _prompt(st), st, None, False
    try:
        words = split_command(line)
    except ConfigError as e:
        return f"\n  {e}\n", _prompt(st), st, None, False
    verb, rest = (words[0], words[1:]) if words else ("", [])
    try:
        if verb == "set" or (verb == "delete" and rest):
            _apply(candidate, words)
            st["pending"].append(line.strip())
        elif words == ["commit"]:
            refused = commit_error(candidate, world.linked(device))
            if candidate == running:
                out = "No configuration changes to commit"
            elif refused:
                out = refused[0]
            else:
                committed, st["pending"] = candidate, []
        elif words == ["discard"]:
            st["pending"] = []
            out = "\n  Changes have been discarded\n"
        elif words == ["save"]:
            out = "Saving configuration to '/config/config.boot'...\nDone"
        elif words == ["compare"] and candidate == running:
            out = "No changes between working and active configurations."
        elif verb == "run" and rest:
            out = run_show(world, device, line.split(None, 1)[1])
        elif words == ["show"]:
            out = render_tree(candidate, _derived(world.with_tree(device, candidate), device))
        elif words == ["exit", "discard"]:
            st["pending"], st["config"] = [], False
            out = "exit"
        elif words == ["exit"]:
            if candidate != running:
                out = "Cannot exit: configuration modified.\nUse 'exit discard' to discard the changes and exit."
            else:
                st["config"], out = False, "exit"
        elif words and words != ["configure"]:
            out = UNSUPPORTED.format(line.strip())
    except Unsupported:
        out = UNSUPPORTED.format(line.strip())
    except ConfigError as e:
        out = f"\n  {e}\n"
    return out, _prompt(st), st, committed, False


def _context(world: "World", device: str, candidate: ConfigTree) -> Context:
    ifaces = set(world.linked(device)) | set(world.network().states[device].interfaces) | {"lo"}
    return Context(sorted(ifaces), candidate)


def complete(world: "World", device: str, state: State, line: str) -> str:
    """What the `?` key lists after `line` in a session in `state`."""
    config = bool(state.get("config"))
    candidate = _candidate(world.tree(device), list(state.get("pending") or []))[0] if config else world.tree(device)
    return completions(line, config, _context(world, device, candidate))
