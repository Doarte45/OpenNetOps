"""The path a simulated ping or traceroute takes, for drawing on the canvas:
the hops each way, and where and why it stopped."""

from __future__ import annotations

from ipaddress import IPv4Address
from typing import Any, Optional

from .network import Network, Trace


def _trace(t: Trace) -> dict[str, Any]:
    return {
        "hops": [
            {"from": h.prev, "from_iface": h.prev_iface, "to": h.device, "to_iface": h.iface}
            for h in t.hops
        ],
        "outcome": t.outcome,
        "at": t.at,
        "outside": t.outside,
    }


def path(
    net: Network, device: str, command: str, dst: IPv4Address, source: Optional[IPv4Address]
) -> dict[str, Any]:
    """The forward trace, and the return trace of whatever answers: the
    destination, or a router reporting why it gave up."""
    fwd = net.trace(device, dst)
    src_addr = source or net.source_address(device, dst)
    answers = fwd.outcome in ("reached", "no_route", "host_unreachable") and fwd.at != device
    back = net.trace(fwd.at, src_addr) if answers and src_addr is not None else None
    return {
        "source": device,
        "destination": str(dst),
        "command": command.split()[0],
        "forward": _trace(fwd),
        "reverse": _trace(back) if back else None,
    }
