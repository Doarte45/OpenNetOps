# The Simulator is a state model behind real Vendor dialects

A Simulated device lets the agent, Quick actions and State checks run offline against Devices that behave consistently, as a lightweight tier beside GNS3 (which stays the place for real network OSes). We chose a **state model**: each Simulated device's configuration is stored on its Node in the `.onops` file, and on every Operation the backend rebuilds the network from that configuration plus the Topology's Links, computes routing tables, and traces `ping`/`traceroute` hop by hop through them. No packets, timers or convergence are modelled.

"Simulated" is a property of the Device, separate from its Vendor: the Vendor still names the dialect (VyOS first, then VPCS), so State checks and their parsers work unchanged on Simulated devices. Each dialect is a front end that parses its configuration commands into the shared model and renders `show` output in that OS's real format; the stored configuration is kept as that dialect's own commands (VyOS `set` lines), so it round-trips exactly.

## Considered options

- **Packet-level, discrete-event simulation** (Packet Tracer's model): needed for packet animation and protocol timing, but several times the work. It can be added later behind the same model.
- **A Vendor of its own** (the old `fake` Vendor with canned output): cheapest, but the agent and State checks would need special cases, and nothing it says is consistent with its configuration or the Links.
- **One invented dialect** for every Simulated device: less code than imitating real OSes, but useless for practising a real OS and invisible to the existing VyOS parsers.

## Consequences

- Commands the Simulator doesn't model answer `% [simulated] command not supported` rather than imitating the OS's own error, so the agent can tell a gap in the Simulator from its own mistake. A `config` Batch with any such line is rejected whole, like a failed VyOS `commit`. (For VyOS configuration this is amended by `0006-vyos-parity.md`: every path VyOS's own grammar accepts is stored, and the ones without simulated behaviour are listed in a note instead.)
- A trace that reaches a Device that is not simulated stops there ("path leaves the simulation"); Topologies may mix both.
- The backend applies a `config` Batch and returns the new configuration with its result; the app writes it back to the Node, so it is saved with the Topology.
- Fidelity is defined by real output: `app/src/stateCheck/fixtures/vyos-real/` holds captures from the lab's VyOS image (2026.02 rolling, FRR 10), and the Simulator must print the same for the same network. A simulated VyOS has the lab VM's four NICs whether or not they are linked, and shows VyOS's factory-default configuration without storing it.
- End hosts are simulated as VPCS (its own small command line, applied at once with no commit; stored as the lines VPCS's `save` writes) and checked against real VPCS output in `backend/tests/fixtures/vpcs-real.json`. Hosts never forward traffic. An unmanaged switch (a switch-Kind Node with no Device config, which is how GNS3's built-in Ethernet switch imports) joins its Links into one network; a switch with a Device config is a Device like any other.
- The `fake` Vendor is retired. Saved files are converted on load: a `fake` switch, hub, cloud or NAT becomes an unmanaged node, an End host a simulated VPCS, anything else a simulated VyOS. New routers and computers from the palette are simulated by default, so a new lab still works offline at once.
- A Node that lives in GNS3 can't be simulated. GNS3 sync deletes from the project any node that stops counting as a GNS3 node, so simulating one would delete its VM; keeping the two apart also means GNS3 sync never sees a Simulated device.
- OSPF (VyOS) is modelled as end states, not as a protocol run: neighbours and their states come straight from both ends' settings (a mismatch leaves the state real FRR gets stuck in), and routes from shortest paths per area, ABR summaries (with ranges, stub and NSSA areas) and ASBR externals. There is no LSA database. Real OSPF elects the DR that came up first and keeps it; the Simulator always elects as if every router started together (highest priority, then router ID), and applies a router-ID change at once where FRR waits for a process restart.
