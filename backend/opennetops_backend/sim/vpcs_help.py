"""VPCS's help for the Simulator: `?` / `help` list the commands, and
`<command> ?` prints a command's syntax, as real VPCS 0.8.4 does (see
tests/fixtures/help-real.json), trimmed to what the Simulator answers.

Text marks *bold* and _underlined_ words the way VPCS styles them; `render`
turns the marks into terminal codes.
"""

from __future__ import annotations

import re
from typing import Optional

from .help import MORE, Cmd, find

V = Cmd  # short, for the tree below


def render(text: str) -> str:
    text = re.sub(r"\*([^*\n]+)\*", "\x1b[1m\\1\x1b[0m", text)
    return re.sub(r"(?<![\w.])_([^_\n]+)_(?![\w])", "\x1b[4m\\1\x1b[0m", text)


IP_SYNTAX = """
*ip* _ARG_ ... [_OPTION_]
  Configure the current VPC's IP settings
    ARG ...:
    _address_ [_mask_] [_gateway_]
    _address_ [_gateway_] [_mask_]
                   Set the VPC's ip, default gateway ip and network mask
                   Default IPv4 mask is /24. Example:
                   *ip 10.1.1.70/26 10.1.1.65* set the VPC's ip to 10.1.1.70,
                   the gateway to 10.1.1.65, the netmask to 255.255.255.192.
                   _mask_ may be written as /26, 26 or 255.255.255.192
"""

SHOW_SYNTAX = """
*show* [_ARG_]
  Show information for ARG
    ARG:
       *ip* [*all*]           Show IPv4 details
                          Shows VPC Name, IP address, mask, gateway, DNS, MAC,
                          lport, rhost:rport and MTU
       *version*            Show the version information

  Notes:
  1. If no parameter is given, the key information of the current VPC will be
     displayed
  2. If 'all' parameter is given for *ip* a reduced view in tablular
     format will be displayed.
"""

SHOW_IP_SYNTAX = """
*show ip* [*all*]
  Show IPv4 details for including:
  VPC Name, IP address, mask, gateway, DNS, MAC, lport, rhost:rport and MTU.
  (reduced view in tablular format if 'all' option used)
"""

PING_SYNTAX = """
*ping* _HOST_ [_OPTION_ ...]
  Ping the network _HOST_. _HOST_ can be an ip address
    Options:
     *-c* _count_       Packet count, default 5
"""

TRACE_SYNTAX = """
*trace* _HOST_ [_OPTION_ ...]
  Print the path packets take to the network _HOST_. _HOST_ can be an ip address.
    Options:
      *-m* _ttl_         Maximum _ttl_, default 8
"""

CLEAR_SYNTAX = """
*clear* *ip*
  Clear ip address.
"""

SAVE_SYNTAX = """
*save*
  Save the configuration to the file _startup.vpc_
"""

TREE = V("", children=(
    V("?", "Print help", runs=True),
    V("clear", "Clear IPv4 address, mask and gateway", args="_ARG_", syntax=CLEAR_SYNTAX,
      children=(V("ip", runs=True),)),
    V("help", "Print help", runs=True),
    V("ip", "Configure the current VPC's IP settings. See *ip ?*", args="_ARG_ ... [_OPTION_]",
      syntax=IP_SYNTAX, runs=True, children=(
          V("<address>", example="10.0.0.5/24", runs=True, children=(
              V("<gateway>", example="10.0.0.1", runs=True),
          )),
      )),
    V("ping", "Ping _HOST_ with ICMP. See *ping ?*", args="_HOST_ [_OPTION_ ...]", syntax=PING_SYNTAX,
      children=(
          V("<host>", example="10.0.0.1", runs=True, children=(
              V("-c", children=(V("<count>", example="2", runs=True),)),
          )),
      )),
    V("quit", "Quit program", runs=True),
    V("save", "Save the configuration", syntax=SAVE_SYNTAX, runs=True),
    V("show", "Print the information of VPCs (default). See *show ?*", args="[_ARG_ ...]",
      syntax=SHOW_SYNTAX, runs=True, children=(
          V("ip", syntax=SHOW_IP_SYNTAX, runs=True, children=(V("all", runs=True),)),
          V("version", runs=True),
      )),
    V("trace", "Print the path packets take to network _HOST_", args="_HOST_ [_OPTION_ ...]",
      syntax=TRACE_SYNTAX, children=(
          V("<host>", example="10.0.0.1", runs=True, children=(
              V("-m", children=(V("<ttl>", example="3", runs=True),)),
          )),
      )),
    V("version", "Shortcut for: *show version*", runs=True),
))

# VPCS has one mode, and a Terminal session on it carries no state.
HELP = {"": (TREE, {})}


def _visible(text: str) -> int:
    return len(re.sub(r"[*_]", "", text))


def commands_list() -> str:
    """What `?` and `help` print."""
    rows = []
    for c in TREE.children:
        head = f"*{c.word}*" + (f" {c.args}" if c.args else "")
        rows.append(head + " " * max(1, 25 - _visible(head)) + c.help)
    body = "\n".join(rows)
    return render(
        f"\n{body}\n\nTo get command syntax help, please enter '*?*' as an argument of the command.\n{MORE}\n"
    )


def syntax(words: list[str]) -> Optional[str]:
    """What `<command> ... ?` prints: the syntax of the deepest command
    named that has one, or None if the first word isn't a simulated
    command."""
    if not words or find(TREE, words[:1]) is None:
        return None
    text = ""
    for i in range(1, len(words) + 1):
        node = find(TREE, words[:i])
        if node is None:
            break
        text = node.syntax or text
    return render(text) if text else None
