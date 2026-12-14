"""The commands a simulated IOS router answers, mode by mode, as ios_cli
trees. The words each mode takes are real IOS's (tests/fixtures/ios-real.json);
the help texts are OpenNetOps' own."""

from __future__ import annotations

from . import ios_ospf_grammar as OG
from . import ios_words as W
from .ios_cli import Node, kw, val

RUNS = {"runs": True}


def _iface(kind: str = "iface", help: str = "", *children: Node, **kwargs) -> Node:
    return val(kind, "INTERFACE", help, *children, example="FastEthernet0/0", **kwargs)


# ---- exec ------------------------------------------------------------------

_PING_OPTS = (
    kw("repeat", "Number of echo requests to send", val("int:1-2147483647", "<1-2147483647>", "How many echo requests", example="2")),
    kw("size", "Size of each echo packet", val("int:36-18024", "<36-18024>", "Packet size in bytes", example="200")),
    kw(
        "source",
        "Address or interface to send from",
        val("ip", "A.B.C.D", "Address to send from", example="10.0.0.1"),
        _iface("iface"),
    ),
    kw("timeout", "How long to wait for each reply", val("int:0-3600", "<0-3600>", "Time in seconds", example="1")),
)
_TRACE_OPTS = (
    kw(
        "source",
        "Address or interface to send from",
        val("ip", "A.B.C.D", "Address to send from", example="10.0.0.1"),
        _iface("iface"),
    ),
    kw("timeout", "How long to wait for each reply", val("int:0-3600", "<0-3600>", "Seconds to wait per probe (3 by default)", example="1")),
)


def _ping() -> Node:
    return kw(
        "ping",
        "Check that an address answers",
        val(
            "host", "WORD", "Address or name to ping", example="10.0.0.1",
            opts=_PING_OPTS, others=W.PING_OPTS, closed=True, **RUNS,
        ),
        others=frozenset({"ancp", "apollo", "appletalk", "atm", "clns", "decnet", "ip", "ipv6", "mpls", "srb", "tag", "vines", "xns"}),
    )


def _traceroute() -> Node:
    return kw(
        "traceroute",
        "Show the hops on the path to an address",
        val(
            "host", "WORD", "Address or name to trace", example="10.0.0.1",
            opts=_TRACE_OPTS, others=W.TRACE_OPTS, closed=True, **RUNS,
        ),
        others=frozenset({"aaa", "appletalk", "clns", "ip", "ipv6", "ipx", "mpls"}),
    )


def _route() -> Node:
    return kw(
        "route",
        "Routes this router knows",
        kw("connected", "Directly attached networks", pipe=True, **RUNS),
        OG.route_ospf(),
        kw("static", "Routes set by hand", pipe=True, **RUNS),
        val(
            "ip", "Hostname or A.B.C.D", "Show routes covering this network",
            val("mask", "A.B.C.D", "Mask of that network", example="255.255.255.0", pipe=True, **RUNS),
            example="10.0.0.0", pipe=True, others=frozenset({"longer-prefixes"}), closed=True, **RUNS,
        ),
        others=W.SHOW_IP_ROUTE, closed=True, pipe=True, **RUNS,
    )


def _show(privileged: bool) -> Node:
    ip = [
        kw("arp", "Learned IP-to-MAC mappings", pipe=True, **RUNS),
        kw(
            "interface",
            "IP settings of each interface",
            kw("brief", "One line per interface", pipe=True, **RUNS),
            _iface("iface", "", pipe=True, **RUNS),
            pipe=True, **RUNS,
        ),
        *(OG.show_ip() if privileged else ()),
        _route(),
    ]
    words = [
        kw("arp", "Learned IP-to-MAC mappings", pipe=True, **RUNS),
        kw("ip", "IP state and settings", *ip, others=(W.SHOW_IP if privileged else W.USER_SHOW_IP), closed=True),
        kw("version", "Software version, hardware and uptime", pipe=True, closed=True, **RUNS),
    ]
    if privileged:
        detail = kw("detail", "Full entry for each neighbor", pipe=True, **RUNS)
        words += [
            kw(
                "cdp",
                "Neighbor discovery (CDP) state",
                kw(
                    "neighbors", "Devices seen on each link",
                    detail, _iface("ifacep", "", detail, pipe=True, **RUNS),
                    pipe=True, **RUNS,
                ),
                others=W.SHOW_CDP, closed=True,
            ),
            kw(
                "interfaces",
                "State, counters and settings of interfaces",
                _iface("iface", "", pipe=True, others=W.SHOW_IFACE_SUFFIX, closed=True, **RUNS),
                pipe=True, **RUNS,
            ),
            kw("privilege", "Print the current privilege level", pipe=True, **RUNS),
            kw(
                "running-config",
                "The configuration in use now",
                kw("interface", "One interface's configuration", _iface("iface", "", pipe=True, **RUNS)),
                others=W.SHOW_RUN, closed=True, pipe=True, **RUNS,
            ),
            kw("startup-config", "The configuration used at boot", pipe=True, **RUNS),
        ]
    else:
        words.append(kw("privilege", "Print the current privilege level", pipe=True, hidden=True, **RUNS))
    return kw(
        "show", "Display the router's state", *words,
        others=(W.SHOW if privileged else W.USER_SHOW), closed=True,
    )


def _terminal() -> Node:
    return kw(
        "terminal",
        "Settings for this session",
        kw("length", "Lines per page", val("int:0-512", "<0-512>", "Lines per page, 0 to never pause", example="0", **RUNS)),
        kw("width", "Characters per line", val("int:0-512", "<0-512>", "Characters per line", example="0", **RUNS)),
        others=W.TERMINAL, closed=True,
    )


def exec_tree(privileged: bool) -> Node:
    common = [
        kw("disable", "Leave privileged mode", **RUNS),
        kw("enable", "Enter privileged mode", **RUNS),
        kw("exit", "End this session", **RUNS),
        kw("logout", "End this session", **RUNS),
        _ping(),
        _show(privileged),
        _terminal(),
        _traceroute(),
    ]
    if privileged:
        common += [
            kw("configure", "Start changing the configuration", kw("terminal", "Type configuration commands here", **RUNS), others=W.CONFIGURE, closed=True),
            kw(
                "copy", "Copy a configuration",
                kw("running-config", "From the configuration in use", kw("startup-config", "To the configuration used at boot", **RUNS)),
            ),
            kw("write", "Save the configuration in use", kw("memory", "Save it for the next boot", **RUNS), others=W.WRITE, closed=True, **RUNS),
        ]
    return Node("", children=tuple(common), others=W.EXEC if privileged else W.USER_EXEC, closed=True)


USER_EXEC = exec_tree(False)
EXEC = exec_tree(True)

# ---- configuration -----------------------------------------------------------

_DISTANCE = val("int:1-255", "<1-255>", "Administrative distance of the route", example="200", **RUNS)
NEXT_HOP_HELP = "Next-hop address"  # ios_apply finds the next hop by it
_NEXT_HOP = val("ip", "A.B.C.D", NEXT_HOP_HELP, _DISTANCE, example="10.0.0.2", **RUNS)


def _ip_route(negate: bool) -> Node:
    hop_iface = _iface("iface0", "", _NEXT_HOP, _DISTANCE, **RUNS)
    return kw(
        "route",
        "Add a route by hand",
        val(
            "ip", "A.B.C.D", "Destination network",
            val("mask", "A.B.C.D", "Mask of the destination network", _NEXT_HOP, hop_iface, example="255.255.0.0", **({"runs": True} if negate else {})),
            example="10.9.0.0",
        ),
        others=frozenset({"profile", "static", "topology", "vrf"}),
        closed=True,
    )


def _secret(what: str) -> tuple[Node, ...]:
    line = val("line", "LINE", f"The {what} in plain text", example="cisco", **RUNS)
    kind = "secret" if what == "user secret" else "password"
    if what.endswith("secret"):
        hashed = kw("5", "An MD5 hash follows", val("word", "WORD", "The hash", example="$1$abcd$0123456789abcdefghijkl", **RUNS))
    else:
        hashed = kw("7", "A type 7 encoded password follows", val("word", "WORD", "The encoded password", example="02050D480809", **RUNS))
    return (kw("0", f"A plain-text {kind} follows", line), hashed, line)


def _username() -> Node:
    def creds() -> tuple[Node, ...]:
        return (
            kw("password", "Password for this user", *_secret("user password")),
            kw("secret", "Hashed secret for this user", *_secret("user secret")),
        )

    return kw(
        "username",
        "Add or change a local user",
        val(
            "word", "WORD", "Name of the user",
            kw("privilege", "Privilege level of this user", val("int:0-15", "<0-15>", "Level from 0 to 15", *creds(), example="15")),
            *creds(),
            example="admin", others=W.USERNAME_OPTS, closed=True,
        ),
    )


def _config_ip(negate: bool) -> Node:
    domain = val("word", "WORD", "Domain name to use", example="lab.local", **RUNS)
    return kw(
        "ip",
        "IP settings for the router",
        kw("domain", "Name lookup settings", kw("name", "Set the router's domain name", domain if not negate else Node("WORD", "Domain name to use", kind="word", example="lab.local", runs=True), **({"runs": True} if negate else {}))),
        kw("domain-name", "Set the router's domain name", domain, **({"runs": True} if negate else {})),
        _ip_route(negate),
        kw("ssh", "SSH server settings", kw("version", "SSH version to accept", val("int:1-2", "<1-2>", "SSH version", example="2", **RUNS), **({"runs": True} if negate else {})), others=W.IP_SSH, closed=True),
        others=W.CONFIG_IP, closed=True,
    )


def config_tree() -> Node:
    enable = kw(
        "enable", "Password for privileged mode",
        kw("password", "Set it as a reversible password", *_secret("'enable' password")),
        kw("secret", "Set it as a hashed secret", *_secret("'enable' secret")),
        others=W.ENABLE, closed=True,
    )
    line_no = val("int:0-1869", "<0-1869>", "First line", val("int:1-1869", "<1-1869>", "Last line", example="4", **RUNS), example="0")
    no = kw(
        "no", "Undo a setting",
        kw("banner", "Text shown at login", kw("motd", "Message of the day", **RUNS)),
        kw("enable", "Password for privileged mode", kw("password", "Set it as a reversible password", **RUNS), kw("secret", "Set it as a hashed secret", **RUNS)),
        kw("hostname", "Name of this router", **RUNS),
        kw("interface", "Change an interface's settings", _iface("iface", "", **RUNS)),
        _config_ip(True),
        OG.router(),
        kw("service", "Turn router services on or off", kw("password-encryption", "Store passwords encoded", **RUNS), others=W.SERVICE, closed=True),
        kw("username", "Add or change a local user", val("word", "WORD", "Name of the user", example="admin", **RUNS)),
        others=W.CONFIG_NO, closed=True,
    )
    return Node("", children=(
        kw("banner", "Text shown at login", kw("motd", "Message of the day", val("line", "LINE", "Text between two copies of one delimiter, e.g. ^text^", example="^Lab only^", **RUNS)), others=W.BANNER, closed=True),
        kw("crypto", "Keys and certificates", kw("key", "Manage the router's keys", kw("generate", "Create a key pair", kw("rsa", "Create an RSA key pair", kw("modulus", "Key size in bits", val("int:360-4096", "<360-4096>", "Bits in the key", example="1024", **RUNS)))))),
        kw("end", "Leave configuration mode", **RUNS),
        enable,
        kw("exit", "Leave configuration mode", **RUNS),
        kw("hostname", "Name of this router", val("word", "WORD", "New name", example="R9", **RUNS)),
        kw("interface", "Change an interface's settings", _iface("iface+", "", **RUNS)),
        _config_ip(False),
        kw("line", "Change a console or remote-login line", kw("aux", "The AUX port", val("int:0-0", "<0-0>", "First line", example="0", **RUNS)), kw("console", "The console port", val("int:0-0", "<0-0>", "First line", example="0", **RUNS)), kw("vty", "Remote-login (Telnet/SSH) lines", line_no)),
        no,
        OG.router(),
        kw("service", "Turn router services on or off", kw("password-encryption", "Store passwords encoded", **RUNS), others=W.SERVICE, closed=True),
        _username(),
    ), others=W.CONFIG, closed=True)


def interface_tree() -> Node:
    address = kw(
        "address", "Address of this interface",
        val("ip", "A.B.C.D", "Interface address", val("mask", "A.B.C.D", "Subnet mask", kw("secondary", "Add it next to the primary address", **RUNS), example="255.255.255.0", **RUNS), example="10.0.0.1"),
        others=frozenset({"dhcp", "pool"}), closed=True,
    )
    no_address = kw(
        "address", "Address of this interface",
        val("ip", "A.B.C.D", "Interface address", val("mask", "A.B.C.D", "Subnet mask", kw("secondary", "Add it next to the primary address", **RUNS), example="255.255.255.0", **RUNS), example="10.0.0.1"),
        **RUNS,
    )
    mtu = kw("mtu", "Largest IP packet sent", val("int:68-1500", "<68-1500>", "Size in bytes", example="1400", **RUNS))
    return Node("", children=(
        kw("description", "Note about this interface", val("line", "LINE", "Note text, up to 200 characters", example="uplink", **RUNS)),
        kw("exit", "Leave interface configuration", **RUNS),
        kw("ip", "IP settings for this interface", address, mtu, OG.ip_ospf(False), others=W.IF_IP, closed=True),
        kw(
            "no", "Undo a setting",
            kw("description", "Note about this interface", **RUNS),
            kw("ip", "IP settings for this interface", no_address, kw("mtu", "Largest IP packet sent", **RUNS), OG.ip_ospf(True), others=W.IF_IP, closed=True),
            kw("shutdown", "Turn this interface off", **RUNS),
            others=W.IF_NO, closed=True,
        ),
        kw("shutdown", "Turn this interface off", **RUNS),
    ), others=W.IF, closed=True)


def line_tree() -> Node:
    transport = kw(
        "input", "Protocols allowed to log in on this line",
        *(kw(p, h, **RUNS) for p, h in (("all", "Any protocol"), ("none", "No protocol"), ("ssh", "SSH"), ("telnet", "Telnet"))),
        others=W.TRANSPORT_INPUT, closed=True,
    )
    return Node("", children=(
        kw("exec-timeout", "Log out idle sessions", val("int:0-35791", "<0-35791>", "Time in minutes", val("int:0-2147483", "<0-2147483>", "Time in seconds", example="0", **RUNS), example="0", **RUNS)),
        kw("exit", "Leave line configuration", **RUNS),
        kw("logging", "How log messages are shown", kw("synchronous", "Don't break into typed input", **RUNS)),
        kw("login", "Ask for a password at login", kw("local", "Check against local users", **RUNS), **RUNS),
        kw(
            "no", "Undo a setting",
            kw("login", "Ask for a password at login", **RUNS),
            kw("password", "Password for this line", **RUNS),
            kw("exec-timeout", "Log out idle sessions", **RUNS),
        ),
        kw("password", "Password for this line", val("line", "LINE", "The line password in plain text", example="cisco", **RUNS)),
        kw("privilege", "Privilege level for this line", kw("level", "Level users start at", val("int:0-15", "<0-15>", "Level from 0 to 15", example="15", **RUNS))),
        kw("transport", "Protocols allowed on this line", transport),
    ), others=W.LINE, closed=True)


CONFIG = config_tree()
INTERFACE = interface_tree()
LINE = line_tree()
ROUTER = OG.router_tree()
