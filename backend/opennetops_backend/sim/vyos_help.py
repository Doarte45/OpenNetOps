"""VyOS's help for the Simulator: what the `?` key lists as you type
(`Possible completions:`), in operational and configuration mode, as real
VyOS 2026.02 prints it (see tests/fixtures/help-real.json), trimmed to the
commands the Simulator answers.

Configuration mode's `set` / `delete` tree is built from the config schema
(vyos_config.SCHEMA), so it lists exactly the paths the Simulator models.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional

from .help import MORE, Cmd, find
from .vyos_config import SCHEMA, ConfigTree, Tag, Token, Val

V = Cmd  # short, for the trees below

# `help` + Enter: real VyOS prints bash's builtins, which the Simulator has not.
HELP_HINT = "% [simulated] press ? for the commands available here"
ENTER = "Execute the current command"


def _ping_option(word: str, arg: str, example: str) -> Cmd:
    return V(word, "Ping options", (V(arg, "Ping options", example=example, runs=True),))


OP = V("", children=(
    V("configure", "Enter configuration mode", runs=True),
    V("ping", "Send Internet Control Message Protocol (ICMP) echo request", (
        V("<x.x.x.x>", "Send Internet Control Message Protocol (ICMP) echo request", example="10.0.0.1",
          runs=True, children=(
              _ping_option("count", "<requests>", "2"),
              _ping_option("deadline", "<seconds>", "2"),
              _ping_option("interval", "<seconds>", "1"),
              _ping_option("size", "<bytes>", "100"),
              _ping_option("source-address", "<x.x.x.x>", "10.0.0.1"),
          )),
    )),
    V("show", "Show system information", (
        V("configuration", "Show available saved configurations", runs=True, children=(
            V("commands", "Show running configuration as set commands", runs=True),
        )),
        V("host", "Show host information", (
            V("name", "Show host name", runs=True),
        )),
        V("interfaces", "Show network interface information", runs=True, children=(
            V("ethernet", "Show specified Ethernet interface information", runs=True),
        )),
        V("ip", "Show IPv4 routing information", (
            V("ospf", "Show IPv4 Open Shortest Path First (OSPF) routing information", runs=True, children=(
                V("interface", "Show IPv4 OSPF interface information", runs=True),
                V("neighbor", "Show IPv4 OSPF neighbor information", runs=True),
                V("route", "Show IPv4 OSPF route information", runs=True),
            )),
            V("route", "Show IP routes", runs=True, children=(
                V("connected", "Connected routes (directly attached subnet or host)", runs=True),
                V("ospf", "Open Shortest Path First (OSPFv2)", runs=True),
                V("static", "Statically configured routes", runs=True),
            )),
        )),
        V("version", "Show system version information", runs=True),
    )),
    V("traceroute", "Trace network path to node", (
        V("<x.x.x.x>", "Trace network path to node", example="10.0.0.1", runs=True),
    )),
))

# ---- configuration mode ---------------------------------------------------
# The schema says which words follow which; these say how `?` shows them.
# Keys are a schema path with each tag or value as "*".

WORDS: dict[str, str] = {
    "interfaces": "Network interfaces",
    "interfaces ethernet": "Ethernet Interface",
    "interfaces ethernet * address": "IP address",
    "interfaces ethernet * description": "Description",
    "interfaces ethernet * disable": "Administratively disable interface",
    "interfaces ethernet * mtu": "Maximum Transmission Unit (MTU)",
    "interfaces loopback": "Loopback Interface",
    "interfaces loopback * address": "IP address",
    "interfaces loopback * description": "Description",
    "protocols": "Routing protocols",
    "protocols ospf": "Open Shortest Path First (OSPF)",
    "protocols ospf area": "OSPF area settings",
    "protocols ospf area * area-type": "Area type",
    "protocols ospf area * area-type nssa": "Not-So-Stubby OSPF area",
    "protocols ospf area * area-type nssa no-summary": "Do not inject inter-area routes into stub",
    "protocols ospf area * area-type stub": "Stub OSPF area",
    "protocols ospf area * area-type stub no-summary": "Do not inject inter-area routes into the stub",
    "protocols ospf area * network": "OSPF network",
    "protocols ospf area * range": "Summarize routes matching a prefix (border routers only)",
    "protocols ospf area * range * cost": "Metric for this range",
    "protocols ospf area * range * not-advertise": "Do not advertise this range",
    "protocols ospf default-information": "Default route advertisment settings",
    "protocols ospf default-information originate": "Distribute a default route",
    "protocols ospf default-information originate always": "Always advertise a default route",
    "protocols ospf default-information originate metric": "OSPF default metric",
    "protocols ospf default-information originate metric-type": "OSPF metric type for default routes (default: 2)",
    "protocols ospf interface": "Interface configuration",
    "protocols ospf interface * area": "Enable OSPF on this interface",
    "protocols ospf interface * cost": "Interface cost",
    "protocols ospf interface * dead-interval": "Interval after which a neighbor is declared dead (default: 40)",
    "protocols ospf interface * hello-interval": "Interval between hello packets (default: 10)",
    "protocols ospf interface * mtu-ignore": "Disable Maximum Transmission Unit (MTU) mismatch detection",
    "protocols ospf interface * network": "Network type",
    "protocols ospf interface * passive": "Suppress routing updates on an interface",
    "protocols ospf interface * priority": "Router priority (default: 1)",
    "protocols ospf parameters": "OSPF specific parameters",
    "protocols ospf parameters router-id": "Override default router identifier",
    "protocols ospf redistribute": "Redistribute information from another routing protocol",
    "protocols ospf redistribute connected": "Redistribute connected routes",
    "protocols ospf redistribute static": "Redistribute statically configured routes",
    "protocols static": "Static Routing",
    "protocols static route": "Static IPv4 route",
    "protocols static route * blackhole": "Silently discard pkts when matched",
    "protocols static route * interface": "Next-hop IPv4 router interface",
    "protocols static route * next-hop": "Next-hop IPv4 router address",
    "system": "System parameters",
    "system host-name": "System host name (default: vyos)",
}

# Leaves VyOS shows as nodes (" >"): they have children the Simulator
# doesn't model.
REAL_NODES = {
    "protocols ospf interface * passive",
    "protocols ospf redistribute connected",
    "protocols ospf redistribute static",
    "protocols static route * blackhole",
}

_AREA = (("<0-4294967295>", "OSPF area number in decimal notation"),
         ("<x.x.x.x>", "OSPF area number in dotted decimal notation"))
_IFACE_AREA = (("<0-4294967295>", "OSPF area ID as decimal notation"),
               ("<x.x.x.x>", "OSPF area ID in IP address notation"))
_ADDRESS = (("<x.x.x.x/x>", "IPv4 address and prefix length"),)


@dataclass(frozen=True)
class Value:
    """How `?` shows a tag or value: its rows, a value the help test types,
    and which existing values it lists after them."""

    rows: tuple[tuple[str, str], ...]
    example: str
    # "ethernet" / "iface": the Device's interfaces; "config": the values
    # configured there; "": none.
    lists: str = "config"


VALUES: dict[str, Value] = {
    "system host-name *": Value((("<text>", "System host name (default: vyos)"),), "R9"),
    "interfaces ethernet *": Value((("ethN", "Ethernet interface name"),), "eth0", "ethernet"),
    "interfaces ethernet * address *": Value(_ADDRESS, "10.0.0.9/24"),
    "interfaces ethernet * description *": Value((("<text>", "Description"),), "uplink"),
    "interfaces ethernet * mtu *": Value((("<68-16000>", "Maximum Transmission Unit in byte"),), "1400"),
    "interfaces loopback *": Value((("lo", "Loopback interface"),), "lo", ""),
    "interfaces loopback * address *": Value(_ADDRESS, "1.1.1.1/32"),
    "interfaces loopback * description *": Value((("<text>", "Description"),), "loopback"),
    "protocols static route *": Value((("<x.x.x.x/x>", "IPv4 static route"),), "10.9.0.0/24"),
    "protocols static route * next-hop *": Value((("<x.x.x.x>", "Next-hop router address"),), "10.0.0.2"),
    "protocols static route * interface *": Value((("<text>", "Gateway interface name"),), "eth0", "iface"),
    "protocols ospf parameters router-id *": Value((("<x.x.x.x>", "Router-ID in IP address format"),), "1.1.1.1"),
    "protocols ospf area *": Value(_AREA, "0"),
    "protocols ospf area * network *": Value((("<x.x.x.x/x>", "OSPF network"),), "10.0.0.0/24"),
    "protocols ospf area * range *": Value((("<x.x.x.x/x>", "Area range prefix"),), "10.9.0.0/16"),
    "protocols ospf area * range * cost *": Value((("<0-16777215>", "Metric for this range"),), "10"),
    "protocols ospf interface *": Value((("<text>", "Interface name"),), "eth0", "iface"),
    "protocols ospf interface * area *": Value(_IFACE_AREA, "0"),
    "protocols ospf interface * cost *": Value((("<1-65535>", "OSPF interface cost"),), "10"),
    "protocols ospf interface * priority *": Value((("<0-255>", "OSPF router priority cost"),), "1"),
    "protocols ospf interface * hello-interval *": Value((("<1-65535>", "Hello interval (seconds)"),), "10"),
    "protocols ospf interface * dead-interval *": Value((("<1-65535>", "Neighbor dead interval (seconds)"),), "40"),
    "protocols ospf interface * network *": Value(
        (("broadcast", "Broadcast network type"), ("point-to-point", "Point-to-point network type")),
        "point-to-point",
    ),
    "protocols ospf default-information originate metric *": Value((("<0-16777214>", "Default metric"),), "10"),
    "protocols ospf default-information originate metric-type *": Value(
        (("<1-2>", "Set OSPF External Type 1/2 metrics"),), "2"
    ),
}


def _key(path: tuple[Token, ...]) -> str:
    return " ".join(t if isinstance(t, str) else "*" for t in path)


def _schema_tree(schema: list[tuple[Token, ...]]) -> tuple[Cmd, ...]:
    """The `set` tree: a node per schema word and one per tag or value (as
    `<key>`, shown as its VALUES rows); a whole schema pattern runs."""

    def build(prefix: tuple[Token, ...]) -> tuple[Cmd, ...]:
        depth, key = len(prefix), _key(prefix)
        nexts: dict[str, Token] = {}
        for pat in schema:
            if len(pat) > depth and _key(pat[:depth]) == key:
                nexts.setdefault(_key(pat[depth : depth + 1]), pat[depth])
        out = []
        for tok in nexts.values():
            path = prefix + (tok,)
            follow = [p[depth + 1] for p in schema if len(p) > depth + 1 and _key(p[: depth + 1]) == _key(path)]
            runs = any(_key(p) == _key(path) for p in schema)
            kids = build(path)
            if isinstance(tok, str):
                multi = any(isinstance(t, Tag) or (isinstance(t, Val) and t.multi) for t in follow)
                node = any(not isinstance(t, Val) for t in follow) or _key(path) in REAL_NODES
                mark = ("+" if multi else " ") + (">" if node else " ")
                out.append(V(tok, WORDS.get(_key(path), ""), kids, runs, mark=mark))
            else:
                value = VALUES[_key(path)]
                mark = " >" if isinstance(tok, Tag) else "  "
                out.append(V(f"<{_key(path)}>", "", kids, runs, value.example, mark=mark, rows=value.rows))
        return tuple(sorted(out, key=lambda c: (not c.placeholder, c.word)))

    return build(())


_SET = _schema_tree(SCHEMA)

CONFIG = V("", children=(
    V("commit", "Commit the current set of changes", runs=True),
    V("delete", "Delete a configuration element", _SET),
    V("discard", "Discard uncommitted changes", runs=True),
    V("exit", "Exit from this configuration level", runs=True, children=(
        V("discard", "Discard any changes", runs=True),
    )),
    V("run", "Run an operational-mode command", tuple(c for c in OP.children if c.word != "configure")),
    V("save", "Save configuration to a file", runs=True),
    V("set", "Set the value of a parameter or create a new element", _SET),
    V("show", "Show the configuration (default values may be suppressed)", runs=True),
))

# Terminal states that put a session in each mode (see vyos_terminal).
HELP = {"op": (OP, {}), "config": (CONFIG, {"config": True})}

# Configuration mode's own `<Enter>` rows, after `commit`, `save`, ... .
CONFIG_ENTER = {
    "commit": "  <Enter>\tCommit working configuration",
    "discard": f"  <Enter>\t{ENTER}",
    "save": "  <Enter>\t\t\t\tSave to system config file",
    "set": f"  <Enter>\t{ENTER}",
    "delete": f"  <Enter>\t{ENTER}",
}


@dataclass
class Context:
    """What `?` lists from the Device itself: its interfaces, and its
    (candidate) configuration."""

    interfaces: list[str] = field(default_factory=list)
    config: ConfigTree = field(default_factory=ConfigTree)


def _row(lead: str, word: str, desc: str, tabs_always: bool = False) -> str:
    """A completion row: the description at column 24, reached with tabs."""
    if not desc and not tabs_always:
        return lead + word
    col, tabs = len(lead) + len(word), 0
    while col < 24 or tabs == 0:
        col, tabs = (col // 8 + 1) * 8, tabs + 1
    return lead + word + "\t" * tabs + desc


def _existing(value: Optional[Value], typed: tuple[str, ...], ctx: Context, deleting: bool) -> list[str]:
    if deleting:
        return ctx.config.values(typed)
    if value is None or not value.lists:
        return []
    if value.lists == "ethernet":
        return [i for i in ctx.interfaces if i.startswith("eth")]
    if value.lists == "iface":
        return ctx.interfaces
    return ctx.config.values(typed)


def _value_rows(c: Cmd, typed: tuple[str, ...], ctx: Context, deleting: bool) -> list[str]:
    """A tag's or value's rows: its kinds (not when deleting), the values
    there now, or a blank row when there are none."""
    lead = c.mark + " "
    value = VALUES.get(c.word[1:-1])
    rows = [] if deleting else [_row(lead, w, d, True) for w, d in c.rows]
    now = _existing(value, typed, ctx, deleting)
    rows += [_row(lead, v, "", True) for v in now] or ([] if deleting else [_row(lead, "", "", True)])
    return rows


def completions(line: str, config: bool, ctx: Optional[Context] = None) -> str:
    """What `?` prints after `line`: the words that may come next (or that
    complete the word being typed), or why nothing can."""
    ctx = ctx or Context()
    words = line.split()
    partial = words.pop() if words and not line[-1:].isspace() else ""
    node = find(CONFIG if config else OP, words)
    in_tree = config and words[:1] in (["set"], ["delete"])
    deleting = config and words[:1] == ["delete"]
    rows: list[str] = []
    if node and node.runs and not partial:
        rows.append(CONFIG_ENTER.get(words[0], "") if config and len(words) >= 1 and words[0] in CONFIG_ENTER
                    else _row("  ", "<Enter>", ENTER))
    for c in node.children if node else ():
        if partial and (c.placeholder or not c.word.startswith(partial)):
            continue
        if not in_tree:
            rows.append(_row("  ", c.word, c.help))
        elif c.placeholder:
            rows += _value_rows(c, tuple(words[1:]), ctx, deleting)
        elif not deleting or ctx.config.has(tuple(words[1:]) + (c.word,)):
            rows.append(_row(c.mark + " ", c.word, c.help, True))
    if not rows:
        return f"% [simulated] nothing simulated follows: {line.strip()}"
    if not config or not in_tree:
        # Rows sharing a description show it once (VyOS's op-mode lists).
        for i in range(len(rows) - 1, 0, -1):
            desc = rows[i].rpartition("\t")[2]
            if "\t" in rows[i] and desc == rows[i - 1].rpartition("\t")[2] and "<Enter>" not in rows[i - 1]:
                rows[i] = rows[i].partition("\t")[0]
    if not words and not partial:
        rows.append(MORE)
    return "\n".join(["Possible completions:", *rows, "      "])
