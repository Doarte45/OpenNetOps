# OpenNetOps

A desktop workbench where a person and an AI agent design a network **Topology** and operate its **Devices**, with every action on a device approved and audited.

## Topology

**Topology**:
The document the user edits: **Nodes** joined by **Links**, saved as an `.onops` file.
_Avoid_: diagram, network map, project (except a **GNS3 project**)

**Node**:
Anything placed on the **Topology** canvas.

**Device**:
A **Node** that runs a network OS identified by its **Vendor**, so commands can be sent to it.
_Avoid_: host, box, router (unless it is one)

**Simulated device**:
A **Device** whose **Vendor** is `fake`; it answers commands without a real connection and never needs the **Vault**.
_Avoid_: fake device, mock device

**Link**:
A connection between two **Nodes**, each end named by an interface.
_Avoid_: edge, cable

**Vendor**:
The OS family of a **Device**, which decides how commands are spoken to it.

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
What asked for an **Operation**: the agent, a **Quick action** or a **State check**.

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
