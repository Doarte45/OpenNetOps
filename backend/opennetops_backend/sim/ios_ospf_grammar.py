"""The OSPF commands a simulated IOS router answers, as ios_cli trees: `router
ospf` and its mode, the interfaces' `ip ospf` lines, and `show ip ospf`.
Help texts are real IOS's (tests/fixtures/ios-ospf-real.json)."""

from __future__ import annotations

from . import ios_ospf_words as O
from .ios_cli import Node, kw, val

RUNS = {"runs": True}
PIPE = {"runs": True, "pipe": True}


def _iface(kind: str = "iface", *children: Node, **kwargs) -> Node:
    return val(kind, "INTERFACE", "", *children, example="FastEthernet0/0", **kwargs)


def _area(*children: Node, **kwargs) -> tuple[Node, Node]:
    """An area, as a number or dotted: both forms take the same words after."""
    return (
        val("int:0-4294967295", "<0-4294967295>", "OSPF area ID as a decimal value", *children, example="1", **kwargs),
        val("ip", "A.B.C.D", "OSPF area ID in IP address format", *children, example="0.0.0.1", **kwargs),
    )


def _pid(help: str = "Process ID", *children: Node, **kwargs) -> Node:
    return val("int:1-65535", "<1-65535>", help, *children, example="1", **kwargs)


# ---- configuration ----------------------------------------------------------------


def router(negate: bool = False) -> Node:
    """`router ospf PID` in global configuration."""
    pid = _pid("Process ID", others=frozenset({"vrf"}), closed=True, **RUNS)
    return kw(
        "router", "Enable a routing process",
        kw("ospf", "Open Shortest Path First (OSPF)", pid),
        others=O.ROUTER_PROTOCOLS, closed=True,
    )


def _range_choices() -> tuple[Node, ...]:
    """What may follow a range's mask: one of these (IOS takes no more)."""
    return (
        kw("advertise", "Advertise this range (default)", **RUNS),
        kw("cost", "User specified metric for this range", val("int:0-16777214", "<0-16777214>", "Advertised metric for this range", example="5", **RUNS)),
        kw("not-advertise", "DoNotAdvertise this range", **RUNS),
    )


def _area_cmd(negate: bool) -> Node:
    stub_more = frozenset(O.STUB - {"no-summary"})
    nssa_more = frozenset(O.NSSA - {"no-summary"})
    summary = kw("no-summary", "Do not send summary LSA into stub area", others=stub_more, closed=True, **RUNS)
    nssa_summary = kw("no-summary", "Do not send summary LSA into NSSA", others=nssa_more, closed=True, **RUNS)
    mask = val(
        "mask", "A.B.C.D", "IP mask for address", *(() if negate else _range_choices()),
        example="255.255.0.0", others=frozenset(), closed=True, **RUNS,
    )
    rng = kw("range", "Summarize routes matching address/mask (border routers only)", val("ip", "A.B.C.D", "IP address to match", mask, example="10.1.0.0"))
    words = (
        kw("nssa", "Specify a NSSA area", nssa_summary, others=nssa_more, closed=True, **RUNS),
        rng,
        kw("stub", "Specify a stub area", summary, others=stub_more, closed=True, **RUNS),
    )
    others = O.AREA_NO if negate else O.AREA
    return kw("area", "OSPF area parameters", *_area(*words, others=others, closed=True, **({"runs": True} if negate else {})))


def _network() -> Node:
    area = kw("area", "Set the OSPF area ID", *_area(**RUNS))
    wildcard = val("mask", "A.B.C.D", "OSPF wild card bits", area, example="0.0.0.255")
    return kw("network", "Enable routing on an IP network", val("ip", "A.B.C.D", "Network number", wildcard, example="10.0.0.0"))


def _originate(negate: bool) -> Node:
    opts = (
        kw("always", "Always advertise default route"),
        kw("metric", "OSPF default metric", val("int:0-16777214", "<0-16777214>", "OSPF metric", example="5")),
        kw("metric-type", "OSPF metric type for default routes", val("int:1-2", "<1-2>", "OSPF Link State type", example="1")),
    )
    return kw(
        "default-information", "Control distribution of default information",
        kw("originate", "Distribute a default route", opts=opts, others=frozenset({"route-map"}), closed=True, **RUNS),
    )


def _redistribute() -> Node:
    def proto(word: str, help: str) -> Node:
        subnets = kw("subnets", "Consider subnets for redistribution into OSPF")
        return kw(word, help, opts=(subnets,), others=O.REDISTRIBUTE_OPTS, closed=True, **RUNS)

    return kw(
        "redistribute", "Redistribute information from another routing protocol",
        proto("connected", "Connected"), proto("static", "Static routes"),
        others=O.REDISTRIBUTE, closed=True,
    )


def _passive() -> Node:
    return kw(
        "passive-interface", "Suppress routing updates on an interface",
        kw("default", "Suppress routing updates on all interfaces", **RUNS),
        _iface("iface", **RUNS),
    )


def router_tree() -> Node:
    reference = kw(
        "reference-bandwidth", "Use reference bandwidth method to assign OSPF cost",
        val("int:1-4294967", "<1-4294967>", "The reference bandwidth in terms of Mbits per second", example="1000", **RUNS),
    )
    router_id = kw("router-id", "router-id for this OSPF process", val("ip", "A.B.C.D", "OSPF router-id in IP address format", example="1.1.1.1", **RUNS))
    no = kw(
        "no", "Negate a command or set its defaults",
        _area_cmd(True),
        # Bare `no auto-cost` (costs not from bandwidth) isn't modelled.
        kw("auto-cost", "Calculate OSPF interface cost according to bandwidth", kw("reference-bandwidth", "Use reference bandwidth method to assign OSPF cost", **RUNS)),
        _originate(True),
        _network(),
        _passive(),
        _redistribute(),
        kw("router-id", "router-id for this OSPF process", **RUNS),
        others=O.ROUTER_NO, closed=True,
    )
    return Node("", children=(
        _area_cmd(False),
        kw("auto-cost", "Calculate OSPF interface cost according to bandwidth", reference, **RUNS),
        _originate(False),
        kw("exit", "Exit from routing protocol configuration mode", **RUNS),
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
        area = kw("area", "Set the OSPF area ID", *_area(**RUNS), **RUNS)
    else:
        value = {}
        area = kw("area", "Set the OSPF area ID", *_area(others=frozenset({"secondaries"}), closed=True, **RUNS))

    def setting(word: str, help: str, kind: str, label: str, vhelp: str, example: str, **extra) -> Node:
        return kw(word, help, val(kind, label, vhelp, example=example, **RUNS), **value, **extra)

    networks = kw("network", "Network type", **RUNS) if negate else kw(
        "network", "Network type",
        kw("broadcast", "Specify OSPF broadcast multi-access network", **RUNS),
        kw("point-to-point", "Specify OSPF point-to-point network", **RUNS),
        others=O.OSPF_NETWORK, closed=True,
    )
    return kw(
        "ospf", "OSPF interface commands",
        _pid("Process ID", area),
        setting("cost", "Interface cost", "int:1-65535", "<1-65535>", "Cost", "10"),
        setting("dead-interval", "Interval after which a neighbor is declared dead", "int:1-65535", "<1-65535>", "Seconds", "40", others=frozenset({"minimal"}), closed=True),
        setting("hello-interval", "Time between HELLO packets", "int:1-65535", "<1-65535>", "Seconds", seconds["example"]),
        kw("mtu-ignore", "Ignores the MTU in DBD packets", **RUNS),
        networks,
        setting("priority", "Router priority", "int:0-255", "<0-255>", "Priority", "0"),
        others=O.IF_IP_OSPF, closed=True,
    )


# ---- exec -------------------------------------------------------------------------


def show_ip() -> tuple[Node, ...]:
    """`show ip ospf ...` and `show ip protocols`."""
    neighbor = kw(
        "neighbor", "Neighbor list",
        kw("detail", "Detailed neighbor information", **PIPE),
        _iface("iface", kw("detail", "Detailed neighbor information", **PIPE), **PIPE),
        val("ip", "Hostname or A.B.C.D", "Neighbor ID", kw("detail", "Detailed neighbor information", **PIPE), example="2.2.2.2", **PIPE),
        others=O.SHOW_OSPF_NEIGHBOR, closed=True, **PIPE,
    )
    interface = kw(
        "interface", "Interface information",
        kw("brief", "Brief interface information", others=O.SHOW_OSPF_BRIEF, closed=True, **PIPE),
        _iface("iface", **PIPE),
        others=O.SHOW_OSPF_INTERFACE, closed=True, **PIPE,
    )
    ospf = kw(
        "ospf", "OSPF information",
        _pid("Process ID number", others=O.SHOW_IP_OSPF, closed=True, **PIPE),
        interface, neighbor,
        others=O.SHOW_IP_OSPF, closed=True, **PIPE,
    )
    protocols = kw("protocols", "IP routing protocol process parameters and statistics", others=O.SHOW_IP_PROTOCOLS, closed=True, **PIPE)
    return ospf, protocols


def route_ospf() -> Node:
    return kw("ospf", "Open Shortest Path First (OSPF)", _pid("Process ID", **PIPE), **PIPE)
