"""`ping` and `traceroute` on a simulated IOS router, printed the way IOS
prints them (tests/fixtures/ios-real.json). Like the Linux probes
(probes.py), a reply has to find its way back, and every run prints the
same: the ARP miss that costs a real lab its first `!` isn't modelled."""

from __future__ import annotations

from ipaddress import IPv4Address
from typing import Optional

from .network import MAX_HOPS, Network
from .probes import LEFT_SIMULATION, _back

ABORT = "Type escape sequence to abort."


def _broadcast_peers(net: Network, src: str, dst: IPv4Address) -> Optional[list[IPv4Address]]:
    """Who answers a ping to a connected network's broadcast address, or
    None if `dst` isn't one."""
    st = net.states[src]
    for i in st.interfaces.values():
        if not net.oper_up(src, i):
            continue
        for a in i.addresses:
            if a.network.prefixlen < 31 and dst == a.network.broadcast_address:
                out = []
                for peer, port in net.peers(src, i.name):
                    pst = net.states.get(peer)
                    pi = pst.interfaces.get(port) if pst else None
                    if pi is not None and net.oper_up(peer, pi):
                        out += [p.ip for p in pi.addresses if p.ip in a.network]
                return out
    return None


def ping(
    net: Network,
    src: str,
    dst: IPv4Address,
    repeat: int = 5,
    size: int = 100,
    source: Optional[IPv4Address] = None,
) -> str:
    lines = [ABORT, f"Sending {repeat}, {size}-byte ICMP Echos to {dst}, timeout is 2 seconds:"]
    if source is not None:
        lines.append(f"Packet sent with a source address of {source} ")
    peers = _broadcast_peers(net, src, dst)
    if peers:
        lines.append("")
        lines += [f"Reply to request {n} from {peers[0]}, {4 * (n % 4 + 1)} ms" for n in range(repeat)]
        return "\n".join(lines)
    char, hops, marker = _outcome(net, src, dst, source)
    lines.append(char * repeat)
    ok = repeat if char == "!" else 0
    tail = f"Success rate is {100 * ok // repeat} percent ({ok}/{repeat})"
    if ok:
        lo, avg, hi = (1, 1, 1) if hops == 0 else (4 * hops, 6 * hops, 8 * hops)
        tail += f", round-trip min/avg/max = {lo}/{avg}/{hi} ms"
    lines.append(tail)
    if marker:
        lines.append(marker)
    return "\n".join(lines)


def _outcome(net: Network, src: str, dst: IPv4Address, source: Optional[IPv4Address]) -> tuple[str, int, str]:
    """(what each echo prints, hops there and back, a trailing marker)."""
    if dst in net.local_addresses(src):
        return "!", 0, ""
    fwd = net.trace(src, dst)
    src_addr = source or net.source_address(src, dst)
    if fwd.outcome == "left_simulation":
        return ".", 0, LEFT_SIMULATION.format(fwd.outside)
    if src_addr is None:
        return ".", 0, ""
    if fwd.outcome == "reached":
        back = _back(net, fwd.at, src, src_addr)
        return ("!", len(fwd.hops) + len(back.hops), "") if back else (".", 0, "")
    if fwd.at != src and fwd.outcome in ("no_route", "host_unreachable", "blackhole"):
        # The router that gave up sends "unreachable" back, if it can.
        return ("U", 0, "") if _back(net, fwd.at, src, src_addr) else (".", 0, "")
    return ".", 0, ""


def traceroute(net: Network, src: str, dst: IPv4Address, source: Optional[IPv4Address] = None) -> str:
    lines = [ABORT, f"Tracing the route to {dst}", "VRF info: (vrf in name/id, vrf out name/id)"]
    if dst in net.local_addresses(src):
        lines.append(f"  1 {dst} 0 msec 0 msec 0 msec")
        return "\n".join(lines)
    fwd = net.trace(src, dst)
    src_addr = source or net.source_address(src, dst)

    def answers(device: str) -> bool:
        return src_addr is not None and _back(net, device, src, src_addr) is not None

    # Each hop answers from the interface the probe came in on, the last one
    # too (its "port unreachable" comes from there, not from `dst`).
    for n, hop in enumerate(fwd.hops, start=1):
        if answers(hop.device):
            lines.append(f"{n:3d} {hop.address} {4 * n} msec {4 * n + 4} msec {4 * n + 4} msec")
        else:
            lines.append(f"{n:3d}  *  *  * ")
    if fwd.outcome == "reached":
        return "\n".join(lines)
    if fwd.outcome == "left_simulation":
        lines.append(LEFT_SIMULATION.format(fwd.outside))
        return "\n".join(lines)
    n = len(fwd.hops) + 1
    if fwd.hops and fwd.outcome in ("no_route", "host_unreachable", "blackhole") and answers(fwd.at):
        lines.append(f"{n:3d} {fwd.hops[-1].address} !H  !H  !H ")
        return "\n".join(lines)
    lines += [f"{k:3d}  *  *  * " for k in range(n, MAX_HOPS + 1)]
    return "\n".join(lines)
