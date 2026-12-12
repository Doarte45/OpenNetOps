"""The commands a simulated IOS router answers, mode by mode, as ios_cli
trees. Help texts are real IOS's (tests/fixtures/ios-real.json)."""

from __future__ import annotations

from . import ios_ospf_grammar as OG
from . import ios_words as W
from .ios_cli import Node, kw, val

RUNS = {"runs": True}


def _iface(kind: str = "iface", help: str = "", *children: Node, **kwargs) -> Node:
    return val(kind, "INTERFACE", help, *children, example="FastEthernet0/0", **kwargs)


# ---- exec ------------------------------------------------------------------

_PING_OPTS = (
    kw("repeat", "specify repeat count", val("int:1-2147483647", "<1-2147483647>", "Repeat count", example="2")),
    kw("size", "specify datagram size", val("int:36-18024", "<36-18024>", "Datagram size", example="200")),
    kw(
        "source",
        "specify source address or name",
        val("ip", "A.B.C.D", "Source address", example="10.0.0.1"),
        _iface("iface"),
    ),
    kw("timeout", "specify timeout interval", val("int:0-3600", "<0-3600>", "Timeout in seconds", example="1")),
)
_TRACE_OPTS = (
    kw(
        "source",
        "specify source address or name",
        val("ip", "A.B.C.D", "Source address", example="10.0.0.1"),
        _iface("iface"),
    ),
    kw("timeout", "specify time out", val("int:0-3600", "<0-3600>", "Wait time (default 3 seconds)", example="1")),
)


def _ping() -> Node:
    return kw(
        "ping",
        "Send echo messages",
        val(
            "host", "WORD", "Ping destination address or hostname", example="10.0.0.1",
            opts=_PING_OPTS, others=W.PING_OPTS, closed=True, **RUNS,
        ),
        others=frozenset({"ancp", "apollo", "appletalk", "atm", "clns", "decnet", "ip", "ipv6", "mpls", "srb", "tag", "vines", "xns"}),
    )


def _traceroute() -> Node:
    return kw(
        "traceroute",
        "Trace route to destination",
        val(
            "host", "WORD", "Trace route to destination address or hostname", example="10.0.0.1",
            opts=_TRACE_OPTS, others=W.TRACE_OPTS, closed=True, **RUNS,
        ),
        others=frozenset({"aaa", "appletalk", "clns", "ip", "ipv6", "ipx", "mpls"}),
    )


def _route() -> Node:
    return kw(
        "route",
        "IP routing table",
        kw("connected", "Connected", pipe=True, **RUNS),
        OG.route_ospf(),
        kw("static", "Static routes", pipe=True, **RUNS),
        val(
            "ip", "Hostname or A.B.C.D", "Network to display information about or hostname",
            val("mask", "A.B.C.D", "Network mask", example="255.255.255.0", pipe=True, **RUNS),
            example="10.0.0.0", pipe=True, others=frozenset({"longer-prefixes"}), closed=True, **RUNS,
        ),
        others=W.SHOW_IP_ROUTE, closed=True, pipe=True, **RUNS,
    )


def _show(privileged: bool) -> Node:
    ip = [
        kw("arp", "IP ARP table", pipe=True, **RUNS),
        kw(
            "interface",
            "IP interface status and configuration",
            kw("brief", "Brief summary of IP status and configuration", pipe=True, **RUNS),
            _iface("iface", "", pipe=True, **RUNS),
            pipe=True, **RUNS,
        ),
        *(OG.show_ip() if privileged else ()),
        _route(),
    ]
    words = [
        kw("arp", "ARP table", pipe=True, **RUNS),
        kw("ip", "IP information", *ip, others=(W.SHOW_IP if privileged else W.USER_SHOW_IP), closed=True),
        kw("version", "System hardware and software status", pipe=True, closed=True, **RUNS),
    ]
    if privileged:
        detail = kw("detail", "Show detailed information", pipe=True, **RUNS)
        words += [
            kw(
                "cdp",
                "CDP information",
                kw(
                    "neighbors", "CDP neighbor entries",
                    detail, _iface("ifacep", "", detail, pipe=True, **RUNS),
                    pipe=True, **RUNS,
                ),
                others=W.SHOW_CDP, closed=True,
            ),
            kw(
                "interfaces",
                "Interface status and configuration",
                _iface("iface", "", pipe=True, others=W.SHOW_IFACE_SUFFIX, closed=True, **RUNS),
                pipe=True, **RUNS,
            ),
            kw("privilege", "Show current privilege level", pipe=True, **RUNS),
            kw(
                "running-config",
                "Current operating configuration",
                kw("interface", "Show interface configuration", _iface("iface", "", pipe=True, **RUNS)),
                others=W.SHOW_RUN, closed=True, pipe=True, **RUNS,
            ),
            kw("startup-config", "Contents of startup configuration", pipe=True, **RUNS),
        ]
    else:
        words.append(kw("privilege", "Show current privilege level", pipe=True, hidden=True, **RUNS))
    return kw(
        "show", "Show running system information", *words,
        others=(W.SHOW if privileged else W.USER_SHOW), closed=True,
    )


def _terminal() -> Node:
    return kw(
        "terminal",
        "Set terminal line parameters",
        kw("length", "Set number of lines on a screen", val("int:0-512", "<0-512>", "Number of lines on screen (0 for no pausing)", example="0", **RUNS)),
        kw("width", "Set width of the display terminal", val("int:0-512", "<0-512>", "Number of characters on a screen line", example="0", **RUNS)),
        others=W.TERMINAL, closed=True,
    )


def exec_tree(privileged: bool) -> Node:
    common = [
        kw("disable", "Turn off privileged commands", **RUNS),
        kw("enable", "Turn on privileged commands", **RUNS),
        kw("exit", "Exit from the EXEC", **RUNS),
        kw("logout", "Exit from the EXEC", **RUNS),
        _ping(),
        _show(privileged),
        _terminal(),
        _traceroute(),
    ]
    if privileged:
        common += [
            kw("configure", "Enter configuration mode", kw("terminal", "Configure from the terminal", **RUNS), others=W.CONFIGURE, closed=True),
            kw(
                "copy", "Copy from one file to another",
                kw("running-config", "Copy from current system configuration", kw("startup-config", "Copy to startup configuration", **RUNS)),
            ),
            kw("write", "Write running configuration to memory, network, or terminal", kw("memory", "Write to NV memory", **RUNS), others=W.WRITE, closed=True, **RUNS),
        ]
    return Node("", children=tuple(common), others=W.EXEC if privileged else W.USER_EXEC, closed=True)


USER_EXEC = exec_tree(False)
EXEC = exec_tree(True)

# ---- configuration -----------------------------------------------------------

_DISTANCE = val("int:1-255", "<1-255>", "Distance metric for this route", example="200", **RUNS)
_NEXT_HOP = val("ip", "A.B.C.D", "Forwarding router's address", _DISTANCE, example="10.0.0.2", **RUNS)


def _ip_route(negate: bool) -> Node:
    hop_iface = _iface("iface0", "", _NEXT_HOP, _DISTANCE, **RUNS)
    return kw(
        "route",
        "Establish static routes",
        val(
            "ip", "A.B.C.D", "Destination prefix",
            val("mask", "A.B.C.D", "Destination prefix mask", _NEXT_HOP, hop_iface, example="255.255.0.0", **({"runs": True} if negate else {})),
            example="10.9.0.0",
        ),
        others=frozenset({"profile", "static", "topology", "vrf"}),
        closed=True,
    )


def _secret(what: str) -> tuple[Node, ...]:
    line = val("line", "LINE", f"The UNENCRYPTED (cleartext) {what}", example="cisco", **RUNS)
    kind = "secret" if what == "user secret" else "password"
    if what.endswith("secret"):
        hashed = kw("5", "Specifies a MD5 HASHED secret will follow", val("word", "WORD", "The HASHED secret string", example="$1$abcd$0123456789abcdefghijkl", **RUNS))
    else:
        hashed = kw("7", "Specifies a HIDDEN password will follow", val("word", "WORD", "The HIDDEN password string", example="02050D480809", **RUNS))
    return (kw("0", f"Specifies an UNENCRYPTED {kind} will follow", line), hashed, line)


def _username() -> Node:
    def creds() -> tuple[Node, ...]:
        return (
            kw("password", "Specify the password for the user", *_secret("user password")),
            kw("secret", "Specify the secret for the user", *_secret("user secret")),
        )

    return kw(
        "username",
        "Establish User Name Authentication",
        val(
            "word", "WORD", "User name",
            kw("privilege", "Set user privilege level", val("int:0-15", "<0-15>", "User privilege level", *creds(), example="15")),
            *creds(),
            example="admin", others=W.USERNAME_OPTS, closed=True,
        ),
    )


def _config_ip(negate: bool) -> Node:
    domain = val("word", "WORD", "Default domain name", example="lab.local", **RUNS)
    return kw(
        "ip",
        "Global IP configuration subcommands",
        kw("domain", "IP DNS Resolver", kw("name", "Define the default domain name", domain if not negate else Node("WORD", "Default domain name", kind="word", example="lab.local", runs=True), **({"runs": True} if negate else {}))),
        kw("domain-name", "Define the default domain name", domain, **({"runs": True} if negate else {})),
        _ip_route(negate),
        kw("ssh", "Configure ssh options", kw("version", "Specify protocol version to be supported", val("int:1-2", "<1-2>", "Protocol version", example="2", **RUNS), **({"runs": True} if negate else {})), others=W.IP_SSH, closed=True),
        others=W.CONFIG_IP, closed=True,
    )


def config_tree() -> Node:
    enable = kw(
        "enable", "Modify enable password parameters",
        kw("password", "Assign the privileged level password (MAX of 25 characters)", *_secret("'enable' password")),
        kw("secret", "Assign the privileged level secret (MAX of 25 characters)", *_secret("'enable' secret")),
        others=W.ENABLE, closed=True,
    )
    line_no = val("int:0-1869", "<0-1869>", "First Line number", val("int:1-1869", "<1-1869>", "Last Line number", example="4", **RUNS), example="0")
    no = kw(
        "no", "Negate a command or set its defaults",
        kw("banner", "Define a login banner", kw("motd", "Set Message of the Day banner", **RUNS)),
        kw("enable", "Modify enable password parameters", kw("password", "Assign the privileged level password (MAX of 25 characters)", **RUNS), kw("secret", "Assign the privileged level secret (MAX of 25 characters)", **RUNS)),
        kw("hostname", "Set system's network name", **RUNS),
        kw("interface", "Select an interface to configure", _iface("iface", "", **RUNS)),
        _config_ip(True),
        OG.router(),
        kw("service", "Modify use of network based services", kw("password-encryption", "Encrypt system passwords", **RUNS), others=W.SERVICE, closed=True),
        kw("username", "Establish User Name Authentication", val("word", "WORD", "User name", example="admin", **RUNS)),
        others=W.CONFIG_NO, closed=True,
    )
    return Node("", children=(
        kw("banner", "Define a login banner", kw("motd", "Set Message of the Day banner", val("line", "LINE", "c banner-text c, where 'c' is a delimiting character", example="^Lab only^", **RUNS)), others=W.BANNER, closed=True),
        kw("crypto", "Encryption module", kw("key", "Long term key operations", kw("generate", "Generate new keys", kw("rsa", "Generate RSA keys", kw("modulus", "Provide number of modulus bits on the command line", val("int:360-4096", "<360-4096>", "size of the key modulus [360-4096]", example="1024", **RUNS)))))),
        kw("end", "Exit from configure mode", **RUNS),
        enable,
        kw("exit", "Exit from configure mode", **RUNS),
        kw("hostname", "Set system's network name", val("word", "WORD", "This system's network name", example="R9", **RUNS)),
        kw("interface", "Select an interface to configure", _iface("iface+", "", **RUNS)),
        _config_ip(False),
        kw("line", "Configure a terminal line", kw("aux", "Auxiliary line", val("int:0-0", "<0-0>", "First Line number", example="0", **RUNS)), kw("console", "Primary terminal line", val("int:0-0", "<0-0>", "First Line number", example="0", **RUNS)), kw("vty", "Virtual terminal", line_no)),
        no,
        OG.router(),
        kw("service", "Modify use of network based services", kw("password-encryption", "Encrypt system passwords", **RUNS), others=W.SERVICE, closed=True),
        _username(),
    ), others=W.CONFIG, closed=True)


def interface_tree() -> Node:
    address = kw(
        "address", "Set the IP address of an interface",
        val("ip", "A.B.C.D", "IP address", val("mask", "A.B.C.D", "IP subnet mask", kw("secondary", "Make this IP address a secondary address", **RUNS), example="255.255.255.0", **RUNS), example="10.0.0.1"),
        others=frozenset({"dhcp", "pool"}), closed=True,
    )
    no_address = kw(
        "address", "Set the IP address of an interface",
        val("ip", "A.B.C.D", "IP address", val("mask", "A.B.C.D", "IP subnet mask", kw("secondary", "Make this IP address a secondary address", **RUNS), example="255.255.255.0", **RUNS), example="10.0.0.1"),
        **RUNS,
    )
    mtu = kw("mtu", "Set IP Maximum Transmission Unit", val("int:68-1500", "<68-1500>", "MTU (bytes)", example="1400", **RUNS))
    return Node("", children=(
        kw("description", "Interface specific description", val("line", "LINE", "Up to 200 characters describing this interface", example="uplink", **RUNS)),
        kw("exit", "Exit from interface configuration mode", **RUNS),
        kw("ip", "Interface Internet Protocol config commands", address, mtu, OG.ip_ospf(False), others=W.IF_IP, closed=True),
        kw(
            "no", "Negate a command or set its defaults",
            kw("description", "Interface specific description", **RUNS),
            kw("ip", "Interface Internet Protocol config commands", no_address, kw("mtu", "Set IP Maximum Transmission Unit", **RUNS), OG.ip_ospf(True), others=W.IF_IP, closed=True),
            kw("shutdown", "Shutdown the selected interface", **RUNS),
            others=W.IF_NO, closed=True,
        ),
        kw("shutdown", "Shutdown the selected interface", **RUNS),
    ), others=W.IF, closed=True)


def line_tree() -> Node:
    transport = kw(
        "input", "Define which protocols to use when connecting to the terminal server",
        *(kw(p, h, **RUNS) for p, h in (("all", "All protocols"), ("none", "No protocols"), ("ssh", "TCP/IP SSH protocol"), ("telnet", "TCP/IP Telnet protocol"))),
        others=W.TRANSPORT_INPUT, closed=True,
    )
    return Node("", children=(
        kw("exec-timeout", "Set the EXEC timeout", val("int:0-35791", "<0-35791>", "Timeout in minutes", val("int:0-2147483", "<0-2147483>", "Timeout in seconds", example="0", **RUNS), example="0", **RUNS)),
        kw("exit", "Exit from line configuration mode", **RUNS),
        kw("logging", "Modify message logging facilities", kw("synchronous", "Synchronized message output", **RUNS)),
        kw("login", "Enable password checking", kw("local", "Local password checking", **RUNS), **RUNS),
        kw(
            "no", "Negate a command or set its defaults",
            kw("login", "Enable password checking", **RUNS),
            kw("password", "Set a password", **RUNS),
            kw("exec-timeout", "Set the EXEC timeout", **RUNS),
        ),
        kw("password", "Set a password", val("line", "LINE", "The UNENCRYPTED (cleartext) line password", example="cisco", **RUNS)),
        kw("privilege", "Change privilege level for line", kw("level", "Assign default privilege level for line", val("int:0-15", "<0-15>", "Default privilege level for line", example="15", **RUNS))),
        kw("transport", "Define transport protocols for line", transport),
    ), others=W.LINE, closed=True)


CONFIG = config_tree()
INTERFACE = interface_tree()
LINE = line_tree()
ROUTER = OG.router_tree()
