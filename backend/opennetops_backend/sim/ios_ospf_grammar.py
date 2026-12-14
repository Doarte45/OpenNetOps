"""The OSPF commands a simulated IOS router answers, as ios_cli trees: `router
ospf` and its mode, the interfaces' `ip ospf` lines, and `show ip ospf`.
The words each mode takes are real IOS's (tests/fixtures/ios-ospf-real.json);
the help texts are OpenNetOps' own."""

from __future__ import annotations

from . import ios_ospf_words as O
from .ios_cli import Node, kw, val

RUNS = {"runs": True}
PIPE = {"runs": True, "pipe": True}


def _iface(kind: str = "iface", *children: Node, **kwargs) -> Node:
    return val(kind, "INTERFACE", "", *children, example="FastEthernet0/0", **kwargs)


# ios_ospf_apply finds the area in a Match by these.
AREA_NUMBER_HELP = "Area as a number"
AREA_DOTTED_HELP = "Area in dotted form"


def _area(*children: Node, **kwargs) -> tuple[Node, Node]:
    """An area, as a number or dotted: both forms take the same words after."""
    return (
        val("int:0-4294967295", "<0-4294967295>", AREA_NUMBER_HELP, *children, example="1", **kwargs),
        val("ip", "A.B.C.D", AREA_DOTTED_HELP, *children, example="0.0.0.1", **kwargs),
    )


def _pid(help: str = "OSPF process number", *children: Node, **kwargs) -> Node:
    return val("int:1-65535", "<1-65535>", help, *children, example="1", **kwargs)


# ---- configuration ----------------------------------------------------------------


def router(negate: bool = False) -> Node:
    """`router ospf PID` in global configuration."""
    pid = _pid("OSPF process number", others=frozenset({"vrf"}), closed=True, **RUNS)
    return kw(
        "router", "Start or change a routing protocol",
        kw("ospf", "Link-state routing (OSPF)", pid),
        others=O.ROUTER_PROTOCOLS, closed=True,
    )


def _range_choices() -> tuple[Node, ...]:
    """What may follow a range's mask: one of these (IOS takes no more)."""
    return (
        kw("advertise", "Announce the summary (the default)", **RUNS),
        kw("cost", "Set the summary's cost", val("int:0-16777214", "<0-16777214>", "Cost to announce", example="5", **RUNS)),
        kw("not-advertise", "Hide the summarized routes", **RUNS),
    )


def _area_cmd(negate: bool) -> Node:
    stub_more = frozenset(O.STUB - {"no-summary"})
    nssa_more = frozenset(O.NSSA - {"no-summary"})
    summary = kw("no-summary", "Keep inter-area routes out of the stub area", others=stub_more, closed=True, **RUNS)
    nssa_summary = kw("no-summary", "Keep inter-area routes out of the NSSA", others=nssa_more, closed=True, **RUNS)
    mask = val(
        "mask", "A.B.C.D", "Mask of the summary", *(() if negate else _range_choices()),
        example="255.255.0.0", others=frozenset(), closed=True, **RUNS,
    )
    rng = kw("range", "Announce one summary for these routes (area border routers)", val("ip", "A.B.C.D", "Summary network", mask, example="10.1.0.0"))
    words = (
        kw("nssa", "Make the area not-so-stubby", nssa_summary, others=nssa_more, closed=True, **RUNS),
        rng,
        kw("stub", "Make the area a stub", summary, others=stub_more, closed=True, **RUNS),
    )
    others = O.AREA_NO if negate else O.AREA
    return kw("area", "Settings for one area", *_area(*words, others=others, closed=True, **({"runs": True} if negate else {})))


def _network() -> Node:
    area = kw("area", "Area to join", *_area(**RUNS))
    wildcard = val("mask", "A.B.C.D", "Wildcard mask (inverse of a subnet mask)", area, example="0.0.0.255")
    return kw("network", "Run OSPF on interfaces in a range", val("ip", "A.B.C.D", "Network address", wildcard, example="10.0.0.0"))


def _originate(negate: bool) -> Node:
    opts = (
        kw("always", "Announce it even with no default route"),
        kw("metric", "Cost of the default route", val("int:0-16777214", "<0-16777214>", "Cost to use", example="5")),
        kw("metric-type", "External type of the default route", val("int:1-2", "<1-2>", "Type 1 or 2", example="1")),
    )
    return kw(
        "default-information", "Default route settings",
        kw("originate", "Announce a default route", opts=opts, others=frozenset({"route-map"}), closed=True, **RUNS),
    )


def _redistribute() -> Node:
    def proto(word: str, help: str) -> Node:
        subnets = kw("subnets", "Include subnetted routes")
        return kw(word, help, opts=(subnets,), others=O.REDISTRIBUTE_OPTS, closed=True, **RUNS)

    return kw(
        "redistribute", "Bring in routes from another source",
        proto("connected", "Directly attached networks"), proto("static", "Routes set by hand"),
        others=O.REDISTRIBUTE, closed=True,
    )


def _passive() -> Node:
    return kw(
        "passive-interface", "Don't send OSPF hellos out of an interface",
        kw("default", "Make every interface passive", **RUNS),
        _iface("iface", **RUNS),
    )


def router_tree() -> Node:
    reference = kw(
        "reference-bandwidth", "Bandwidth that costs 1",
        val("int:1-4294967", "<1-4294967>", "Bandwidth in Mbit/s", example="1000", **RUNS),
    )
    router_id = kw("router-id", "Set this router's OSPF ID", val("ip", "A.B.C.D", "ID in dotted form", example="1.1.1.1", **RUNS))
    no = kw(
        "no", "Undo a setting",
        _area_cmd(True),
        # Bare `no auto-cost` (costs not from bandwidth) isn't modelled.
        kw("auto-cost", "Derive interface costs from bandwidth", kw("reference-bandwidth", "Bandwidth that costs 1", **RUNS)),
        _originate(True),
        _network(),
        _passive(),
        _redistribute(),
        kw("router-id", "Set this router's OSPF ID", **RUNS),
        others=O.ROUTER_NO, closed=True,
    )
    return Node("", children=(
        _area_cmd(False),
        kw("auto-cost", "Derive interface costs from bandwidth", reference, **RUNS),
        _originate(False),
        kw("exit", "Leave router configuration", **RUNS),
        _network(),
        no,
        _passive(),
        _redistribute(),
        router_id,
    ), others=O.ROUTER, closed=True)


def ip_ospf(negate: bool) -> Node:
    """The `ip ospf` words in interface configuration."""
    seconds = {"example": "10"}
    if negate:
        value = {"runs": True}
        area = kw("area", "Area to join", *_area(**RUNS), **RUNS)
    else:
        value = {}
        area = kw("area", "Area to join", *_area(others=frozenset({"secondaries"}), closed=True, **RUNS))

    def setting(word: str, help: str, kind: str, label: str, vhelp: str, example: str, **extra) -> Node:
        return kw(word, help, val(kind, label, vhelp, example=example, **RUNS), **value, **extra)

    networks = kw("network", "OSPF network type", **RUNS) if negate else kw(
        "network", "OSPF network type",
        kw("broadcast", "Shared segment with a DR", **RUNS),
        kw("point-to-point", "Link with one neighbor, no DR", **RUNS),
        others=O.OSPF_NETWORK, closed=True,
    )
    return kw(
        "ospf", "OSPF settings for this interface",
        _pid("OSPF process number", area),
        setting("cost", "Cost of this interface", "int:1-65535", "<1-65535>", "Cost value", "10"),
        setting("dead-interval", "Seconds without hellos before a neighbor is dropped", "int:1-65535", "<1-65535>", "Time in seconds", "40", others=frozenset({"minimal"}), closed=True),
        setting("hello-interval", "Seconds between hellos", "int:1-65535", "<1-65535>", "Time in seconds", seconds["example"]),
        kw("mtu-ignore", "Skip the MTU check with neighbors", **RUNS),
        networks,
        setting("priority", "Priority in DR election", "int:0-255", "<0-255>", "Priority value", "0"),
        others=O.IF_IP_OSPF, closed=True,
    )


# ---- exec -------------------------------------------------------------------------


def show_ip() -> tuple[Node, ...]:
    """`show ip ospf ...` and `show ip protocols`."""
    neighbor = kw(
        "neighbor", "OSPF neighbors",
        kw("detail", "Full entry for each neighbor", **PIPE),
        _iface("iface", kw("detail", "Full entry for each neighbor", **PIPE), **PIPE),
        val("ip", "Hostname or A.B.C.D", "Router ID of a neighbor", kw("detail", "Full entry for each neighbor", **PIPE), example="2.2.2.2", **PIPE),
        others=O.SHOW_OSPF_NEIGHBOR, closed=True, **PIPE,
    )
    interface = kw(
        "interface", "OSPF interfaces",
        kw("brief", "One line per interface", others=O.SHOW_OSPF_BRIEF, closed=True, **PIPE),
        _iface("iface", **PIPE),
        others=O.SHOW_OSPF_INTERFACE, closed=True, **PIPE,
    )
    ospf = kw(
        "ospf", "OSPF state",
        _pid("OSPF process number", others=O.SHOW_IP_OSPF, closed=True, **PIPE),
        interface, neighbor,
        others=O.SHOW_IP_OSPF, closed=True, **PIPE,
    )
    protocols = kw("protocols", "Routing protocols running and their settings", others=O.SHOW_IP_PROTOCOLS, closed=True, **PIPE)
    return ospf, protocols


def route_ospf() -> Node:
    return kw("ospf", "Routes learned by OSPF", _pid("OSPF process number", **PIPE), **PIPE)
