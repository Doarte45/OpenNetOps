"""The VyOS front end of the Simulator: op-mode commands and the
configuration session (`set` / `delete` / `commit`)."""

from __future__ import annotations

import ipaddress
import re
from typing import TYPE_CHECKING, Optional

from . import probes, vyos_help, vyos_ospf_show, vyos_show
from .model import DeviceState
from .vyos_config import (
    DEFAULTS,
    AlreadyExists,
    ConfigError,
    ConfigTree,
    Path,
    Unsupported,
    missing_interfaces,
    render_commands,
    render_tree,
    split_command,
    to_state,
)
from .vyos_help import HELP_HINT, completions

if TYPE_CHECKING:
    from . import World

HELP = vyos_help.HELP
UNSUPPORTED = "% [simulated] command not supported: {}"
REJECTED = "% [simulated] batch rejected; the configuration was not changed"
# After a commit that stored paths VyOS accepts but the Simulator doesn't
# model: they are kept and shown, and change nothing in the network.
NOT_SIMULATED = (
    "% [simulated] stored without simulated behaviour"
    " (routing and probes act as if these settings were absent):"
)
DISCARDED = (
    "% [simulated] uncommitted changes were discarded when the session closed "
    "(end the batch with `commit`)"
)
# `ping` options the Simulator understands. Timing options change nothing in
# a simulation, so they are accepted and ignored.
PING_OPTIONS = {"count", "source-address", "size", "timeout", "deadline", "interval"}
CONFIG_WORDS = {"set", "delete", "commit", "save", "configure", "discard", "compare"}


def load(config: list[str]) -> ConfigTree:
    return ConfigTree.from_commands(config)


def dump(tree: ConfigTree) -> list[str]:
    """The configuration as it is stored on the Node."""
    return render_commands(tree)


def state(name: str, tree: ConfigTree, linked: list[str]) -> DeviceState:
    return to_state(tree, linked)


def mac(world: "World", device: str, iface: str) -> str:
    return vyos_show.mac(device, world.network().states[device].interfaces[iface])


def _derived(world: "World", device: str) -> list[Path]:
    """Lines VyOS shows that aren't stored: hw-ids, the factory defaults,
    and the default host name."""
    st = world.network().states[device]
    hw = [
        ("interfaces", "ethernet", i.name, "hw-id", vyos_show.mac(device, i))
        for i in st.interfaces.values()
        if not i.loopback
    ]
    tree = world.tree(device)
    host = [] if tree.has(("system", "host-name")) else [("system", "host-name", "vyos")]
    return hw + DEFAULTS + host


# ---- op mode -------------------------------------------------------------


def run_show(world: "World", device: str, line: str) -> str:
    if line.split() == ["help"]:
        return HELP_HINT
    if line.rstrip().endswith("?"):
        # What the `?` key would list: an Operation can't press keys.
        return completions(line.rstrip()[:-1], config=False)
    cmd, bar, pipe = line.partition("|")
    out = _op(world, device, cmd.strip())
    if not bar:
        return out
    m = re.fullmatch(r"\s*(match|no-match)\s+(.+?)\s*", pipe)
    if not m:
        return UNSUPPORTED.format(line.strip())
    pattern = m.group(2).strip("'\"")
    try:
        rx = re.compile(pattern)
    except re.error:
        rx = re.compile(re.escape(pattern))
    keep = m.group(1) == "match"
    return "\n".join(ln for ln in out.splitlines() if bool(rx.search(ln)) == keep)


def _op(world: "World", device: str, cmd: str) -> str:
    net = world.network()
    words = cmd.split()
    if not words:
        return ""
    ospf = _ospf_command(cmd)
    if ospf is not None:
        render = OSPF_COMMANDS.get(ospf)
        return render(net, device) if render else UNSUPPORTED.format(cmd)
    if words[0] in CONFIG_WORDS:
        return f"\n  Invalid command: {words[0]} [{' '.join(words[1:2])}]\n"
    w = tuple(words)
    if w == ("show", "interfaces"):
        return vyos_show.show_interfaces(net, device)
    if w == ("show", "interfaces", "ethernet"):
        return vyos_show.show_interfaces_ethernet(net, device)
    if w[:3] == ("show", "ip", "route") and len(w) <= 4:
        kind = {None: None, "connected": "C", "static": "S", "ospf": "O"}.get(w[3] if len(w) == 4 else None, "?")
        if kind != "?":
            return vyos_show.show_ip_route(net, device, kind)
    if w == ("show", "configuration", "commands"):
        return "\n".join(render_commands(world.tree(device), _derived(world, device)))
    if w == ("show", "configuration"):
        return render_tree(world.tree(device), _derived(world, device))
    if w == ("show", "version"):
        return vyos_show.show_version(net.states[device].hostname)
    if w == ("show", "host", "name"):
        return net.states[device].hostname
    if w in (("ip", "-j", "addr", "show"), ("ip", "-j", "address", "show"), ("ip", "-j", "addr")):
        return vyos_show.ip_json(net, device)
    if w[0] in ("ping", "traceroute") and len(w) >= 2:
        return _probe(world, device, w)
    return UNSUPPORTED.format(cmd)


def _parse_probe(w: tuple[str, ...]) -> Optional[tuple[ipaddress.IPv4Address, dict[str, str]]]:
    """`ping`/`traceroute` destination and options, or None if the Simulator
    doesn't take the command."""
    try:
        dst = ipaddress.IPv4Address(w[1])
    except (ValueError, IndexError):
        return None
    opts = dict(zip(w[2::2], w[3::2], strict=False))
    allowed = PING_OPTIONS if w[0] == "ping" else set()
    if len(w[2:]) % 2 or set(opts) - allowed:
        return None
    return dst, opts


def probe(world: "World", device: str, line: str) -> Optional[tuple[ipaddress.IPv4Address, Optional[ipaddress.IPv4Address]]]:
    """What a `ping`/`traceroute` command probes: (destination, source)."""
    w = tuple(line.partition("|")[0].split())
    parsed = _parse_probe(w) if w[:1] in (("ping",), ("traceroute",)) else None
    if parsed is None:
        return None
    try:
        source = ipaddress.IPv4Address(parsed[1]["source-address"]) if "source-address" in parsed[1] else None
    except ValueError:
        return None
    return parsed[0], source


OSPF_COMMANDS = {
    "show ip ospf": vyos_ospf_show.show_ip_ospf,
    "show ip ospf json": vyos_ospf_show.show_ip_ospf_json,
    "show ip ospf interface": vyos_ospf_show.show_ip_ospf_interface,
    "show ip ospf interface json": vyos_ospf_show.show_ip_ospf_interface_json,
    "show ip ospf neighbor": vyos_ospf_show.show_ip_ospf_neighbor,
    "show ip ospf neighbor json": vyos_ospf_show.show_ip_ospf_neighbor_json,
    "show ip ospf route": vyos_ospf_show.show_ip_ospf_route,
}


def _ospf_command(cmd: str) -> Optional[str]:
    """A `show ip ospf ...` command, typed directly or through
    `vtysh -c "..."`, as one normalized string; None for anything else."""
    m = re.fullmatch(r"""vtysh\s+-c\s+(["'])(.*)\1""", cmd.strip())
    inner = " ".join((m.group(2) if m else cmd).split())
    return inner if inner.startswith("show ip ospf") else None


def _probe(world: "World", device: str, w: tuple[str, ...]) -> str:
    parsed = _parse_probe(w)
    if parsed is None:
        hint = "" if re.fullmatch(r"[\d.]+", w[1]) else " (only IPv4 addresses, no host names)"
        return UNSUPPORTED.format(" ".join(w)) + hint
    dst, opts = parsed
    net = world.network()
    if w[0] == "traceroute":
        return probes.traceroute(net, device, dst)
    try:
        count = max(1, min(int(opts.get("count", "3")), 100))
        size = max(0, min(int(opts.get("size", "56")), 65507))
        for timing in ("timeout", "deadline", "interval"):
            float(opts.get(timing, "1"))
        source = ipaddress.IPv4Address(opts["source-address"]) if "source-address" in opts else None
    except ValueError:
        return UNSUPPORTED.format(" ".join(w))
    if source is not None and source not in net.local_addresses(device):
        return "ping: bind: Cannot assign requested address"
    return probes.ping(net, device, dst, count=count, source=source, size=size)


# ---- config session ------------------------------------------------------


def commit_error(candidate: ConfigTree, linked: list[str]) -> Optional[tuple[str, str]]:
    """Why VyOS would refuse to commit `candidate`: (its output, a one-line
    summary), or None if the commit goes through."""
    missing = missing_interfaces(candidate, linked)
    if not missing:
        return None
    name = missing[0]
    return (
        f"[ interfaces ethernet {name} ]\n"
        f'Interface "{name}" does not exist!\n'
        f"[[interfaces ethernet {name}]] failed\nCommit failed",
        f'Commit failed: interface "{name}" does not exist',
    )


def run_config(
    world: "World", device: str, commands: list[str]
) -> tuple[str, Optional[str], Optional[ConfigTree]]:
    """Apply a `config` Batch as one VyOS configuration session.

    Returns ``(transcript, error, committed)``. Any error rejects the whole
    Batch (`committed` is None and nothing changes). Changes not followed by
    `commit` are discarded when the session closes, as on real VyOS.
    """
    original = world.tree(device)
    running = original.copy()
    candidate = running.copy()
    linked = world.linked(device)
    prompt = f"vyos@{world.network().states[device].hostname}# "
    lines = ["configure", "[edit]"]

    def fail(msg: str, summary: Optional[str] = None) -> tuple[str, Optional[str], Optional[ConfigTree]]:
        lines.append(msg)
        lines.append(REJECTED)
        return "\n".join(lines), summary or msg.strip().splitlines()[0].strip(), None

    for cmd in commands:
        lines.append(prompt + cmd)
        try:
            words = split_command(cmd)
        except ConfigError as e:
            return fail(f"\n  {e}\n")
        if not words:
            continue
        verb, path = words[0], tuple(words[1:])
        try:
            if verb == "set":
                candidate.set(path)
            elif verb == "delete" and path:
                candidate.delete(path)
            elif verb == "commit" and len(words) == 1:
                if candidate == running:
                    lines.append("No configuration changes to commit")
                else:
                    refused = commit_error(candidate, linked)
                    if refused:
                        return fail(*refused)
                    running = candidate.copy()
                    # The prompt keeps the old host name until the next login.
                    world = world.with_tree(device, running)
            elif verb == "save" and len(words) == 1:
                lines.append("Saving configuration to '/config/config.boot'...\nDone")
            elif verb == "discard" and len(words) == 1:
                candidate = running.copy()
                lines.append("\n  Changes have been discarded\n")
            elif verb == "run" and path:
                lines.append(run_show(world, device, cmd.split(None, 1)[1]))
            elif words == ["exit", "discard"]:
                candidate = running.copy()
                lines.append("Warning: configuration changes have not been saved.\nexit")
            elif verb in ("configure", "exit") and len(words) == 1:
                if verb == "exit" and candidate != running:
                    lines.append(
                        "Cannot exit: configuration modified.\n"
                        "Use 'exit discard' to discard the changes and exit."
                    )
            else:
                return fail(UNSUPPORTED.format(cmd))
        except Unsupported:
            return fail(UNSUPPORTED.format(cmd))
        except AlreadyExists as e:
            lines.append(f"\n  {e}\n")
        except ConfigError as e:
            return fail(f"\n  {e}\n")
        lines.append("[edit]")
    if candidate != running:
        lines.append(DISCARDED)
    before = set(original.paths())
    added = [p for p in running.unsimulated() if p not in before]
    if added:
        lines.append(NOT_SIMULATED)
        lines += ["  " + line for line in render_commands(ConfigTree(added), mask=True)]
    return "\n".join(lines), None, (running if running != original else None)
