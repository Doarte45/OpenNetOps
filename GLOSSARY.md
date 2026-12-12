# OpenNetOps

A desktop workbench where a person and an AI agent design a network **Topology** and operate its **Devices**, with every action on a device approved and audited.

## Topology

**Topology**:
The document the user edits: **Nodes** joined by **Links**, saved as an `.onops` file.
_Avoid_: diagram, network map, project (except a **GNS3 project**)

**Node**:
Anything placed on the **Topology** canvas.

**Device**:
A **Node** that runs an OS identified by its **Vendor**: a network OS, or a host OS on a **Computer**.
_Avoid_: host, box, router (unless it is one)

**Kind**:
What a **Device** is on the **Topology**: its icon and role (router, switch, **Computer**, …). Independent of its **Vendor**.
_Avoid_: type, symbol

**Computer**:
The **Kind** for an end user's machine. Its **Vendor** is a host OS: `linux`, `windows`, or `vpcs` for a GNS3 Virtual PC.
_Avoid_: PC, VPCS (as a **Kind**)

**Laptop**:
The **Kind** for a **Computer** drawn as a laptop. Same **Vendors** and behaviour; only its icon differs.

**Server**:
The **Kind** for a machine that hosts services for others. Same **Vendors** as a **Computer**; only its role differs.

**End host**:
A **Node** of an End-host **Kind** (**Computer**, **Laptop**, **Server**, and the IP phone, printer and IoT device Kinds), or a **Device** whose **Vendor** is a host OS. A **State check** never checks one.
_Avoid_: client, endpoint

**Unmanaged end host**:
An **End host** with no **Vendor**: drawn only, with no OS to operate. IP phones, printers and IoT devices start this way.

**Diagram-only**:
Said of a **Vendor** that can be drawn but not automated yet (`windows`): no **Operation** may target it.

**Unmanaged switch**:
A **Node** of the switch **Kind** that is not a **Device**: it has no OS to operate and joins everything linked to it into one network.
_Avoid_: dumb switch, bridge

**Simulated device**:
A **Device** whose commands the **Simulator** answers instead of a real connection; it never needs the **Vault**. Its **Vendor** still decides how commands are spoken to it.
_Avoid_: fake device, mock device

**Simulator**:
The model of the network that answers **Simulated devices** from their stored configuration and the **Topology**'s **Links**, without sending any traffic.
_Avoid_: emulator (that is GNS3), fake

**Real capture**:
Output recorded from a real device in the GNS3 lab for a scenario (its **Nodes**, **Links** and configuration), which the **Simulator** must print the same way for the same network.
_Avoid_: golden file, snapshot

**Link**:
A connection between two **Nodes**, each end named by an interface.
_Avoid_: edge, cable

**Vendor**:
The OS of a **Device**, which decides how commands are spoken to it. Chosen separately from its **Kind**.
_Avoid_: OS (in code and the file format; the UI may say "OS")

## Operating devices

**Batch**:
A list of commands sent to one **Device** in one mode: `show` (read-only) or `config` (changes the device).

**Operation**:
One attempt to run one or more **Batches**, together with its audit record of who asked, what was approved and what happened.
_Avoid_: job, task, execution

**Operation runner**:
The single place every **Operation** goes through, whatever asked for it, so that unlocking the **Vault**, **Approval**, device status and the audit record follow one set of rules.
_Avoid_: executor (that is the sidecar's device-connection code)

**Source**:
What asked for an **Operation**: the agent, a **Quick action** or a **State check**. The audit record of a **Terminal session** shows the Source `terminal`.

**Approval**:
The user's yes or no on a change before it happens; required for every `config` **Batch** and for agent edits to the **Topology**.
_Avoid_: confirmation, consent

**Vault**:
The encrypted store of device credentials; it must be unlocked before an **Operation** can reach a **Device** that is not a **Simulated device**.
_Avoid_: credential store, keychain

**Quick action**:
A canned `show` **Batch** the user runs on one **Device** from the canvas, without the agent.

**State check**:
A sweep of `show` **Batches** across the **Topology** whose results are checked into **Findings**.

**Terminal session**:
The user's own live command line on one **Device**, opened in the dock under the canvas. Not an **Operation** and needs no **Approval**; its transcript is audited when it closes. See `docs/adr/0002-terminal-sessions.md`.
_Avoid_: console (that is a GNS3 transport), shell

**Finding**:
One problem or confirmation produced by a **State check**.

**Lens**:
A way of colouring the canvas: physical, or health (from the latest **State check**).

## Conversations

**Thread**:
One saved conversation with the agent, tied to a **Topology** file.
_Avoid_: chat, session, conversation

**Compaction**:
Replacing the older part of a **Thread** with a summary so it fits the model's context.
