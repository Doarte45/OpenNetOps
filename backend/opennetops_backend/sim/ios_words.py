"""Every keyword real IOS 15.2(4)S6 (7206VXR) accepts at some points of its
command line, as its `?` listed them (tests/fixtures/ios-real.json). The
Simulator models only some; the rest tell a command it doesn't model
(`% [simulated] command not supported`) from a typo (`% Invalid input`), and
place the `^` where real IOS does."""

from __future__ import annotations

USER_EXEC = frozenset(
    """
    access-enable access-profile atmdx attach clear connect crypto disable
    disconnect do-exec enable exit help lat lig lock login logout mrinfo mstat
    mtrace name-connection pad ping ppp release renew resume rlogin
    routing-context set show slip ssh systat tclquit tdm telnet terminal
    traceroute tunnel udptn where x28 x3 xremote
    """.split()
)
USER_SHOW = frozenset(
    """
    aaa acircuit adjacency alps ancp aps arp auto backup bfd bgp bootflash:
    bootvar c7200 calendar call call-home capability cca cdapi class-map clock
    cns compress connection context controllers cops crypto dampening
    device-sensor dialer disk0: disk1: drip dss eigrp event-manager exception
    facility-alarm flash: flow-sampler format fras-host funi hosts hw-module
    if-mgr ima inventory ip ipam ipc ipv6 kerberos kron l2vpn lisp location
    login management memory microcode mls modemcap mpls mtm ncia odm-format
    ospfv3 parser policy-map ppp pppoe qbm radius rbscp resource-group rmon
    rom-monitor route-tag sasl service-routing sessions sgbp slot0: slot1:
    snmp srcp srp ssh subscriber syscon tacacs tdm template terminal
    test_rib_access time-range topology upgrade users vc-group version vfi
    vnet vpdn vrf vrrp vrrs warm-reboot wsma xconnect xos xsd-format
    """.split()
)
USER_SHOW_IP = frozenset(
    """
    accounting aliases arp as-path-access-list bgp cache casa cef dfp dhcp drp
    eigrp explicit-paths extcommunity-list flow helper-address http icmp igmp
    interface irdp lisp local masks mfib mobile mrib mrm mroute msdp multicast
    nhrp ospf pgm pim policy policy-list portbundle prefix-list protocols
    redirects rip route rpf rsvp rtp sap sla sockets ssh static subscriber tcp
    traffic vrf
    """.split()
)
EXEC = frozenset(
    """
    access-enable access-profile access-template alps archive atmdx attach
    auto beep bfe calendar call-home cd chkflash clear clock cns configure
    connect connectedapps copy crypto debug delete dir disable disconnect
    do-exec enable erase event exit format fsck help hw-module if-mgr isdn
    l2vpn lat lig lock logging login logout microcode mkdir monitor more mpls
    mrinfo mrm mstat mtrace name-connection ncia no pad partition ping ppp pwd
    release reload rename renew restart resume rlogin rmdir routing-context
    rsh sdlc send set setup show slip snmp spec-file squeeze ssh start-chat
    systat tarp tclquit tclsh tdm telnet terminal test traceroute tunnel udptn
    undebug undelete upgrade verify where which-route write x28 x3 xconnect
    xremote
    """.split()
)
SHOW = frozenset(
    """
    aaa access-expression access-lists acircuit adjacency aliases alignment
    alps ancp apollo appletalk aps arap archive arp async auto backup beep bfd
    bgp bootflash: bootvar bridge bsc bstun buffers c7200 calendar call
    call-home capability cca cdapi cdp cef class-map clns clock cls cns
    compress configuration connectedapps connection context controllers cops
    crypto dampening data-corruption database debugging decnet derived-config
    device-sensor dhcp diag dialer disk0: disk1: dlsw dmvpn dnsix drip dspu
    dss dwnld_mgr dxi eap ecc eigrp entry environment event event-manager
    exception facility-alarm file flash: flow flow-sampler format frame-relay
    fras fras-host funi glbp history hosts html hw-module idb idmgr if-mgr ima
    interfaces inventory ip ipam ipc ipv6 isis kerberos key kron l2vpn l3vpn
    lat line lisp llc2 lnm local-ack location logging login management memory
    mfib microcode mls modemcap monitor mpls mtm nbf ncia netbios-cache
    netconf network-clocks nhrp nmsp node ntp object-group odm-format ospfv3
    parser pas pci persistent pfr platform policy-manager policy-map ppp
    pppatm pppoe privilege processes protocols qbm qllc radius radius-proxy
    rbscp redirect region registry reload resource resource-group rhosts rib
    rif rmon rom-monitor route-map route-tag running-config sampler sasl sdllc
    service-routing services sessions sgbp sgi slot0: slot1: smf smrp sna
    snapshot snmp source-bridge spanning-tree srcp srp ssh ssm stacks standby
    startup-config stun subscriber subscriber-policy subsys syscon tacacs tarp
    tcp tdm tech-support template terminal test_rib_access time-range topology
    track translate tunnel upgrade users vc-group version vfi vines vlan-range
    vlans vnet vpdn vrf vrrp vrrs vtemplate warm-reboot whoami wsma x25 x29
    xconnect xos xremote xsd-format
    """.split()
)
SHOW_IP = frozenset(
    """
    access-lists accounting aliases arp as-path-access-list bgp cache casa cef
    community-list dfp dhcp drp eigrp explicit-paths extcommunity-list flow
    helper-address http icmp igmp interface irdp lisp local masks mfib mobile
    mrib mrm mroute msdp multicast nat nbar nhrp ospf pgm pim policy
    policy-list portbundle prefix-list protocols redirects rib rip route rpf
    rsvp rtp sap sctp sla sockets ssh static subscriber tcp traffic
    traffic-export trigger-authentication vrf wccp
    """.split()
)
SHOW_IP_ROUTE = frozenset(
    """
    bgp connected dhcp eigrp isis lisp list loops mobile multicast
    next-hop-override nhrp odr ospf ospfv3 profile repair-paths rip static
    summary supernets-only tag topology track-table vrf
    """.split()
)
IFACE_TYPES = frozenset(
    """
    ACR ATM-ACR Analysis-Module Async Auto-Template BVI CDMA-Ix CEM-ACR
    CTunnel Container Dialer EsconPhy FastEthernet Fcpa Filter Filtergroup
    GMPLS GigabitEthernet Group-Async IMA-ACR LISP LongReachEthernet Loopback
    Lspvif MFR Multilink NVI Null Port-channel Portgroup Pos-channel SBC
    SONET_ACR SSLVPN-VIF SYSCLOCK Service-Engine Tunnel Vif Vir-cem-ACR
    Virtual-PPP Virtual-Template Virtual-TokenRing Vlan multiservice
    pseudowire range vasileft vasiright voaBypassIn voaBypassOut voaFilterIn
    voaFilterOut voaIn voaOut
    """.split()
)
CONFIG = frozenset(
    """
    aaa access-list alias alps ancp apollo appletalk arap archive arp
    async-bootp auto banner bba-group beep bfd bfd-template boot bridge bstun
    buffers busy-message call call-history-mib call-home cdp cef chat-script
    class-map clns clock cns config-register configuration connect
    connectedapps control-plane cops crypto decnet default default-value
    define device-sensor dialer dialer-list dlsw dnsix-dmdp dnsix-nat do-exec
    downward-compatible-config dspint dspu eap enable end ethernet event
    exception exit file flow flow-sampler-map format frame-relay
    global-address-family help hostname hw-module hw-module interface ip ipc
    ipv6 isis kerberos key kron l2 l2tp l2tp-class l2vpn l3vpn lat li-view
    line lnm locaddr-priority-list location logging login login-string
    map-class map-list memory memory-size menu microcode mls modemcap monitor
    mop mpls multilink ncia netbios netconf network-clock-select nmsp no ntp
    object-group parser password pfr pfr-map policy-map policy-peer ppp
    privilege process process-max-time prompt pseudowire-class
    pseudowire-static-oam qos rbe redirect regexp resource resource-group
    resume-string rif rlogin rmon route-map route-tag router rsrb sampler
    sap-priority-list sasl scheduler scripting security service service-policy
    service-routing sgbp sgi shell smrp sna snmp snmp-server source-bridge
    srcp stacks standby state-machine stun subscriber subscriber-policy syscon
    tacacs-server tarp template terminal-queue tftp-server time-range track
    translate upgrade username vc-group vines virtual-profile virtual-template
    vlan vpdn vpdn-group vpdn-template vrf vrrs vty-async warm-reboot wsma x25
    x29 xconnect xremote
    """.split()
)
CONFIG_IP = frozenset(
    """
    access-list accounting-list accounting-threshold accounting-transits
    address-pool alias arp as-path bgp-community bootp casa cef classless
    community-list default-gateway default-network dhcp dhcp-client dhcp-relay
    dhcp-server domain domain-list domain-lookup domain-name drp explicit-path
    extcommunity-list finger flow-aggregation flow-cache flow-capture
    flow-egress flow-export flow-top-talkers forward-protocol ftp gdp
    gratuitous-arps host host-routing hostname hp-host http icmp identd igmp
    kerberos local mfib mobile mrm mroute msdp multicast multicast-routing
    name-server nat nbar options ospf pgm pim policy-list portbundle
    prefix-list radius rcmd reflexive-list route routing rsvp rtcp sap scp
    security sla source-route ssh sticky-arp subnet-zero subscriber tacacs tcp
    telnet tftp traffic-export trigger-authentication udptn verify vrf wccp
    """.split()
)
CONFIG_NO = frozenset(
    """
    aaa access-list alias alps ancp apollo appletalk arap archive arp
    async-bootp auto banner bba-group beep bfd bfd-template boot bridge bstun
    buffers busy-message call call-history-mib call-home cdp cef chat-script
    class-map clns clock cns config-register configuration connect
    connectedapps control-plane cops crypto decnet default-value define
    device-sensor dialer dialer-list dlsw dnsix-dmdp dnsix-nat do-exec
    downward-compatible-config dspint dspu eap enable end ethernet event
    exception exit file flow flow-sampler-map format frame-relay
    global-address-family hostname hw-module hw-module interface ip ipc ipv6
    isis kerberos key kron l2 l2tp l2tp-class l2vpn l3vpn lat li-view line lnm
    locaddr-priority-list location logging login login-string map-class
    map-list memory memory-size menu microcode mls modemcap monitor mop mpls
    multilink ncia netbios netconf network-clock-select nmsp ntp object-group
    parser password pfr pfr-map policy-map policy-peer ppp privilege process
    process-max-time prompt pseudowire-class pseudowire-static-oam qos rbe
    redirect regexp resource resource-group resume-string rif rlogin rmon
    route-map route-tag router rsrb sampler sap-priority-list sasl scheduler
    scripting security service service-policy service-routing sgbp sgi shell
    smrp sna snmp snmp-server source-bridge srcp stacks standby state-machine
    stun subscriber subscriber-policy syscon tacacs-server tarp template
    terminal-queue tftp-server time-range track translate upgrade username
    vc-group vines virtual-profile virtual-template vlan vpdn vpdn-group
    vpdn-template vrf vrrs vty-async warm-reboot wsma x25 x29 xconnect xremote
    """.split()
)
IF = frozenset(
    """
    aaa access-expression ancp apollo appletalk arp backup bandwidth bfd
    bgp-policy bridge-group carrier-delay cdp channel-group clns cmns crypto
    dampening decnet default delay description dlsw dot1q dspu duplex exit
    fallback-pool flow-sampler fras full-duplex glbp half-duplex help history
    hold-queue ip ipv6 isis iso-igrp keepalive lan-name lat llc2 load-interval
    locaddr-priority location logging loopback mac-address media-type medium
    member mls mop mpls mtu netbios no ntp ospfv3 pppoe pppoe-client
    rate-limit rmon sap-priority service-policy shutdown smrp sna snapshot
    snmp source standby tarp timeout topology transmit-interface tx-ring-limit
    vines vlan-id vlan-range vnet vpdn vrf vrrp xconnect
    """.split()
)
IF_IP = frozenset(
    """
    access-group accounting address authentication bandwidth-percent bgp
    broadcast-address cef cgmp dampening-change dampening-interval dhcp
    directed-broadcast flow header-compression hello-interval helper-address
    hold-time idle-group igmp information-reply irdp lisp load-sharing
    local-proxy-arp mask-reply mfib mobile mrm mroute-cache mtu multicast nat
    nbar next-hop-self ospf pgm pim policy portbundle probe proxy-arp
    rarp-server redirects rgmp rip route-cache router rsvp rtp sap security
    service split-horizon sticky-arp subscriber summary-address tcp
    topology-accounting traffic-export unnumbered unreachables urd verify vrf
    wccp
    """.split()
)
IF_NO = frozenset(
    """
    aaa access-expression ancp apollo appletalk arp backup bandwidth bfd
    bgp-policy bridge-group carrier-delay cdp channel-group clns cmns crypto
    dampening decnet delay description dlsw dot1q dspu duplex fallback-pool
    flow-sampler fras full-duplex glbp half-duplex history hold-queue ip ipv6
    isis iso-igrp keepalive lan-name lat llc2 load-interval locaddr-priority
    location logging loopback mac-address media-type medium member mls mop
    mpls mtu netbios ntp ospfv3 pppoe pppoe-client rate-limit rmon
    sap-priority service-policy shutdown smrp sna snapshot snmp source standby
    tarp timeout topology transmit-interface tx-ring-limit vines vlan-id
    vlan-range vnet vpdn vrf vrrp xconnect
    """.split()
)
LINE = frozenset(
    """
    absolute-timeout access-class activation-character arap autobaud
    autocommand autocommand-options autohangup autoselect buffer-length
    data-character-bits databits default disconnect-character
    dispatch-character dispatch-machine dispatch-timeout domain-lookup editing
    escape-character exec exec-banner exec-character-bits exec-timeout exit
    flowcontrol flush-at-activation full-help help history hold-character
    insecure international ip ipv6 lat length location lockable logging login
    logout-warning modem monitor motd-banner no notify ntp padding parity
    password prc private privilege refuse-message rotary rxspeed script
    session-disconnect-warning session-limit session-timeout
    special-character-bits speed start-character stop-character stopbits
    telnet terminal-type timeout transport txspeed vacant-message width x25
    """.split()
)
PING_OPTS = frozenset(
    """
    data df-bit repeat size source timeout tos validate
    """.split()
)
TRACE_OPTS = frozenset(
    """
    numeric port probe source timeout ttl
    """.split()
)
SHOW_RUN = frozenset(
    """
    aaa all brief class-map flow full interface linenum map-class partition
    policy-map view vnet vrf
    """.split()
)
SHOW_CDP = frozenset(
    """
    entry interface neighbors tlv traffic
    """.split()
)
SHOW_IFACE_SUFFIX = frozenset(
    """
    ATM-ACR Analysis-Module Async Auto-Template CDMA-Ix CEM-ACR CTunnel
    Container Dialer EsconPhy FastEthernet Fcpa Filter Filtergroup
    GigabitEthernet IMA-ACR LongReachEthernet Loopback Lspvif Multilink Null
    Port-channel Portgroup Pos-channel SONET_ACR SSLVPN-VIF Service-Engine
    Tunnel Vif Vir-cem-ACR Virtual-PPP Virtual-Template Virtual-TokenRing Vlan
    accounting counters crb dampening description history irb mac-accounting
    mpls-exp multiservice precedence pseudowire rate-limit stats summary
    vasileft vasiright voaBypassIn voaBypassOut voaFilterIn voaFilterOut voaIn
    voaOut
    """.split()
)
PIPE = frozenset(
    """
    append begin count exclude format include redirect section tee
    """.split()
)
SERVICE = frozenset(
    """
    alignment call-home compress-config config counters dhcp
    disable-ip-fast-frag exec-callback exec-wait finger hide-telnet-addresses
    linenumber nagle old-slip-prompts pad password-encryption prompt
    pt-vty-logging sequence-numbers slave-log tcp-keepalives-in
    tcp-keepalives-out tcp-small-servers telnet-zeroidle timestamps
    udp-small-servers
    """.split()
)
IP_SSH = frozenset(
    """
    authentication-retries break-string dh dscp logging maxstartups port
    precedence pubkey-chain rsa source-interface stricthostkeycheck time-out
    version
    """.split()
)
ENABLE = frozenset(
    """
    last-resort password secret use-tacacs
    """.split()
)
USERNAME_OPTS = frozenset(
    """
    aaa access-class autocommand callback-dialstring callback-line
    callback-rotary dnis nocallback-verify noescape nohangup nopassword
    one-time password privilege secret user-maxlinks view
    """.split()
)
BANNER = frozenset(
    """
    config-save exec incoming login motd prompt-timeout slip-ppp
    """.split()
)
TERMINAL = frozenset(
    """
    autohangup autoselect data-character-bits databits default
    dispatch-character dispatch-timeout domain-lookup download editing
    escape-character exec exec-character-bits flowcontrol full-help help
    history hold-character international ip ipv6 lat length monitor no notify
    padding parity prc rxspeed shell special-character-bits speed
    start-character stop-character stopbits telnet terminal-type transport
    txspeed width
    """.split()
)
WRITE = frozenset(
    """
    core erase memory mib-data network terminal
    """.split()
)
CONFIGURE = frozenset(
    """
    confirm memory network overwrite-network replace revert terminal
    """.split()
)
TRANSPORT_INPUT = frozenset(
    """
    all lat mop nasi none pad rlogin ssh telnet udptn v120
    """.split()
)
