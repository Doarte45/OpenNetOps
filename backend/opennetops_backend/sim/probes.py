"""`ping` and `traceroute` on the simulated network, printed the way the
Linux tools print them (iputils ping, traceroute) — which is what VyOS runs.

A probe succeeds only if both directions work: the reply has to find its way
back from the destination (or from each hop) to the sender's address.
"""

from __future__ import annotations

from ipaddress import IPv4Address
from typing import Optional

from .network import MAX_HOPS, Network, Trace

LEFT_SIMULATION = "% [simulated] path leaves the simulation at {}"


def _rtt(hops: int, seq: int) -> float:
    """A plausible, deterministic round-trip time for `hops` Links."""
    if hops == 0:
        return 0.031  # to the Device itself
    return round(0.35 + 0.42 * hops + 0.013 * (seq % 4), 3)


def _refused(net: Network, src: str, dst: IPv4Address) -> Optional[str]:
    """Why the sender can't even send towards `dst` (the socket's error),
    or None."""
    route = net.lookup(src, dst)
    if route is None:
        return "connect: Network is unreachable"
    if route.blackhole:
        return "connect: Invalid argument"
    return None


def _is_broadcast(net: Network, src: str, dst: IPv4Address) -> bool:
    return any(
        r.kind == "C" and r.prefix.prefixlen < 31 and dst == r.prefix.broadcast_address
        for r in net.routes(src)
    )


def _back(net: Network, frm: str, to_device: str, to_addr: IPv4Address) -> Optional[Trace]:
    """The reply's path, if it gets back to `to_device`."""
    back = net.trace(frm, to_addr)
    return back if back.outcome == "reached" and back.at == to_device else None


def ping(
    net: Network,
    src: str,
    dst: IPv4Address,
    count: int = 3,
    source: Optional[IPv4Address] = None,
    size: int = 56,
) -> str:
    if dst not in net.local_addresses(src):
        if _is_broadcast(net, src, dst):
            return "/bin/ping: Do you want to ping broadcast? Then -b. If not, check your local firewall rules"
        refused = _refused(net, src, dst)
        if refused:
            return f"/bin/ping: {refused}"
    fwd = net.trace(src, dst)
    src_addr = source or net.source_address(src, dst)
    via = f" from {source} :" if source else ""
    head = f"PING {dst} ({dst}){via} {size}({size + 28}) bytes of data."
    lines = [head]
    received = errors = 0
    rtts: list[float] = []
    marker: Optional[str] = LEFT_SIMULATION.format(fwd.outside) if fwd.outcome == "left_simulation" else None
    # Network is static across all echo sequences — compute return path once.
    back = _back(net, fwd.at, src, src_addr) if fwd.outcome == "reached" and src_addr is not None else None
    unreach_reporter: Optional[IPv4Address] = None
    unreach_kind = ""
    if fwd.outcome in ("no_route", "host_unreachable") and src_addr is not None:
        rep = net.source_address(fwd.at, src_addr) if fwd.at != src else src_addr
        if rep is not None and (fwd.at == src or _back(net, fwd.at, src, src_addr)):
            unreach_reporter = rep
            unreach_kind = "Net" if fwd.outcome == "no_route" else "Host"

    if back is not None:
        hops = len(fwd.hops) + len(back.hops)
        ttl = 64 - max(len(back.hops) - 1, 0)
        for seq in range(1, count + 1):
            rtt = _rtt(hops, seq)
            rtts.append(rtt)
            lines.append(f"{size + 8} bytes from {dst}: icmp_seq={seq} ttl={ttl} time={rtt} ms")
        received = count
    elif unreach_reporter is not None:
        for seq in range(1, count + 1):
            lines.append(f"From {unreach_reporter} icmp_seq={seq} Destination {unreach_kind} Unreachable")
        errors = count
    lines.append("")
    lines.append(f"--- {dst} ping statistics ---")
    loss = round(100 * (count - received) / count)
    err = f", +{errors} errors" if errors else ""
    time_ms = 1001 * (count - 1)
    lines.append(
        f"{count} packets transmitted, {received} received{err}, {loss}% packet loss, time {time_ms}ms"
    )
    if rtts:
        avg = sum(rtts) / len(rtts)
        mdev = (sum((r - avg) ** 2 for r in rtts) / len(rtts)) ** 0.5
        lines.append(f"rtt min/avg/max/mdev = {min(rtts):.3f}/{avg:.3f}/{max(rtts):.3f}/{mdev:.3f} ms")
    else:
        lines.append("")
    if marker:
        lines.append(marker)
    return "\n".join(lines)


def traceroute(net: Network, src: str, dst: IPv4Address) -> str:
    head = f"traceroute to {dst} ({dst}), {MAX_HOPS} hops max, 60 byte packets"
    refused = None if dst in net.local_addresses(src) else _refused(net, src, dst)
    if refused:
        return f"{head}\n{refused}"
    fwd = net.trace(src, dst)
    src_addr = net.source_address(src, dst)
    lines = [head]

    def times(hops: int, flag: str = "") -> str:
        if flag == " !N":
            # Routers rate-limit unreachables: the third probe gets none.
            return "  ".join(f"{_rtt(hops, s):.3f} ms{flag}" for s in range(2)) + " *"
        return "  ".join(f"{_rtt(hops, s):.3f} ms{flag}" for s in range(3))

    # A router with no route answers the probe that reaches it with "net
    # unreachable" instead of "time exceeded", so it shows !N at its own hop.
    no_route_at = fwd.at if fwd.outcome == "no_route" and fwd.hops else None
    for n, hop in enumerate(fwd.hops, start=1):
        last = n == len(fwd.hops) and fwd.outcome == "reached"
        addr = dst if last else hop.address
        flag = " !N" if hop.device == no_route_at and n == len(fwd.hops) else ""
        if src_addr is not None and _back(net, hop.device, src, src_addr):
            lines.append(f"{n:2d}  {addr} ({addr})  {times(2 * n, flag)}")
        else:
            lines.append(f"{n:2d}  * * *")
    if fwd.outcome == "reached" or (no_route_at and src_addr and _back(net, no_route_at, src, src_addr)):
        return "\n".join(lines)
    n = len(fwd.hops) + 1
    if fwd.outcome == "left_simulation":
        lines.append(LEFT_SIMULATION.format(fwd.outside))
        return "\n".join(lines)
    if fwd.outcome == "host_unreachable" and src_addr is not None:
        reporter = net.source_address(fwd.at, src_addr) if fwd.at != src else src_addr
        if reporter is not None and (fwd.at == src or _back(net, fwd.at, src, src_addr)):
            # Reported once ARP gives up, about 3 s later.
            lines.append(f"{n:2d}  {reporter} ({reporter})  {times(7100 + n, ' !H')}")
            return "\n".join(lines)
    # Dropped silently (blackhole, a loop, no way back): stars to the limit.
    lines.extend(f"{k:2d}  * * *" for k in range(n, MAX_HOPS + 1))
    return "\n".join(lines)
