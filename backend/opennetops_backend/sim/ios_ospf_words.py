"""Keywords real IOS 15.2(4)S6 accepts in its OSPF commands, as its `?`
listed them (tests/fixtures/ios-ospf-real.json); see ios_words.py."""

from __future__ import annotations

ROUTER_PROTOCOLS = frozenset(
    """
    bgp eigrp isis iso-igrp lisp mobile odr ospf ospfv3 rip
    """.split()
)
ROUTER = frozenset(
    """
    address-family area auto-cost bfd capability compatible default
    default-information default-metric discard-route distance
    distribute-list domain-id domain-tag event-log exit help ignore
    interface-id ispf limit local-rib-criteria log-adjacency-changes max-lsa
    max-metric maximum-paths mpls neighbor network no nsf passive-interface
    prefix-priority prefix-suppression priority queue-depth redistribute
    router-id shutdown snmp summary-address timers traffic-share
    ttl-security
    """.split()
)
ROUTER_NO = frozenset(
    """
    address-family area auto-cost bfd capability compatible
    default-information default-metric discard-route distance
    distribute-list domain-id domain-tag event-log ignore interface-id ispf
    limit local-rib-criteria log-adjacency-changes max-lsa max-metric
    maximum-paths mpls neighbor network nsf passive-interface
    prefix-priority prefix-suppression priority queue-depth redistribute
    router-id shutdown snmp summary-address timers traffic-share
    ttl-security
    """.split()
)
AREA = frozenset(
    """
    authentication capability default-cost filter-list nssa range sham-link
    stub virtual-link
    """.split()
)
AREA_NO = frozenset(
    """
    authentication capability default-cost filter-list nssa range sham-link
    stub virtual-link
    """.split()
)
STUB = frozenset(
    """
    no-ext-capability no-summary
    """.split()
)
NSSA = frozenset(
    """
    default-information-originate no-ext-capability no-redistribution
    no-summary translate
    """.split()
)
RANGE = frozenset(
    """
    advertise cost not-advertise
    """.split()
)
REDISTRIBUTE = frozenset(
    """
    bgp connected eigrp isis iso-igrp lisp maximum-prefix mobile odr ospf
    ospfv3 rip static vrf
    """.split()
)
REDISTRIBUTE_OPTS = frozenset(
    """
    metric metric-type nssa-only route-map subnets tag
    """.split()
)
DEFAULT_INFO = frozenset(
    """
    always metric metric-type route-map
    """.split()
)
IF_IP_OSPF = frozenset(
    """
    authentication authentication-key bfd cost database-filter dead-interval
    demand-circuit flood-reduction hello-interval lls message-digest-key
    mtu-ignore network prefix-suppression priority resync-timeout
    retransmit-interval shutdown transmit-delay ttl-security
    """.split()
)
OSPF_NETWORK = frozenset(
    """
    broadcast non-broadcast point-to-multipoint point-to-point
    """.split()
)
SHOW_IP_OSPF = frozenset(
    """
    border-routers database events flood-list interface max-metric mpls
    neighbor nsf request-list retransmission-list rib sham-links statistics
    summary-address timers topology-info traffic virtual-links
    """.split()
)
SHOW_OSPF_NEIGHBOR = frozenset(
    """
    detail sorted summary
    """.split()
)
SHOW_OSPF_INTERFACE = frozenset(
    """
    brief multicast topology
    """.split()
)
SHOW_OSPF_BRIEF = frozenset(
    """
    multicast topology
    """.split()
)
SHOW_IP_PROTOCOLS = frozenset(
    """
    multicast summary topology vrf
    """.split()
)
