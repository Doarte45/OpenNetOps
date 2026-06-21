# OpenNetOps V2 Project Review

## Executive Summary

OpenNetOps V2 has a strong foundation. The architecture is clear: an Electron and React renderer talks to a local FastAPI sidecar, and the sidecar performs device execution through Netmiko. The project also has a useful separation between canvas state, agent tools, and backend execution.

Several parts are already working well: the backend has meaningful tests, the fake-device simulator makes development practical without live infrastructure, the topology editor supports undo/redo, drag/drop nodes, links, annotations, and inspector editing, and the agent command model already gates config-mode commands behind user approval.

The biggest gaps are around trust, validation, and operational confidence. The renderer receives the provider API key, IPC file writes are too permissive, topology validation is weak, operational readiness is only lightly represented, change approval is thin for real network operations, credential management is incomplete in the UI, command history is not persistent, agent chat session management is missing, and the canvas-agent connection could be much stronger.

## What Looks Good

### Clear Local Sidecar Architecture

- **Area:** Architecture
- **What looks good:** The app uses a clean local split: Electron/React for UI, FastAPI for local device operations, and Netmiko for SSH execution.
- **Why it matters:** This keeps device-facing logic out of the renderer and creates a natural boundary for future hardening.
- **Example:** The renderer uses a `SidecarClient` to call endpoints like `/topology`, `/execute`, and `/vendors`.
- **What to keep doing:** Continue treating the sidecar as the operational boundary. Over time, move more sensitive operations, such as provider API calls, behind this boundary.

### Good Separation Between Editor State And Agent Tools

- **Area:** Frontend architecture
- **What looks good:** The topology store owns nodes, links, history, clipboard, and mutations. Agent topology tools call store methods instead of directly manipulating React component internals.
- **Why it matters:** Centralized mutations make undo/redo, validation, and future approval gates easier to implement.
- **Example:** Agent tools call methods such as `replaceTopology`, `addNodesAndLinks`, `removeNode`, and `updateNetops`.
- **What to keep doing:** Keep all canvas mutations flowing through a small set of store methods, then add validation and operation history at that layer.

### Meaningful Backend Test Coverage

- **Area:** Tests
- **What looks good:** The backend tests cover credentials, fake devices, topology indexing, executor behavior, failure isolation, and output truncation.
- **Why it matters:** The backend is the part that touches real devices, so regression coverage here is especially valuable.
- **Example:** Tests verify that fake devices do not call Netmiko and that one failed batch does not break sibling batches.
- **What to keep doing:** Add tests before expanding backend behavior, especially for validation, timeouts, per-device locks, and credential APIs.

### Useful Fake-Device Simulator

- **Area:** Developer experience
- **What looks good:** The fake vendor path lets the app demonstrate and test command flows without physical or virtual network devices.
- **Why it matters:** This makes demos, local development, and automated tests much easier.
- **Example:** Fake devices can return canned `show` output and accept config-mode transcripts.
- **What to keep doing:** Expand fake-device scenarios when new UX is added, such as preflight checks, operation history, and approval previews.

### Functional Canvas Foundation

- **Area:** Canvas UX
- **What looks good:** The canvas already supports drag/drop node creation, link creation, interface auto-naming, selection, undo/redo, copy/paste, annotations, context menus, and inspector editing.
- **Why it matters:** This gives the product a real topology-editing foundation rather than a simple static diagram.
- **Example:** Users can create a router from the palette, connect it to another device, and edit per-end interface names in the inspector.
- **What to keep doing:** Improve discoverability and validation before adding many new drawing features.

### Config-Mode Approval Gate

- **Area:** Agent safety
- **What looks good:** The `run_commands` tool asks for user approval before config-mode batches execute.
- **Why it matters:** This is the right safety model for an agent that can modify network devices.
- **Example:** A proposed config batch is shown in chat with `Reject` and `Approve & Run` actions.
- **What to keep doing:** Keep approval as a first-class workflow, but evolve it into a richer change-review experience.

## Technical Findings

### High: Renderer Receives Provider API Key

- **Status:** Resolved — LLM calls now route through a `POST /v1/chat/completions` proxy on the Python sidecar. The renderer points pi-ai at the sidecar and authenticates with the sidecar bearer token; the sidecar injects `OPENROUTER_API_KEY` server-side. The provider key never reaches the renderer, and the `env:openrouterKey` IPC was removed.
- **Severity:** High
- **Area affected:** Security, Electron trust boundary, model provider billing
- **Issue:** The OpenRouter API key is loaded in Electron main, sent to the renderer, then injected into `globalThis.process.env`. That makes the renderer a sensitive trust boundary.
- **Why it matters:** Renderer code has a larger attack surface than main or the sidecar. Any renderer compromise, unsafe dependency, or accidental global leak could expose a billable provider key.

**Concrete example:**

```ts
// Current shape
const key = await window.api.getOpenRouterKey();
g.process.env.OPENROUTER_API_KEY = opts.openrouterApiKey;
```

**Suggested fix:**

Move model calls behind Electron main or the Python sidecar. The renderer should send user messages and receive streamed results, but it should never hold the provider API key.

**Example target flow:**

```text
Renderer ChatPanel
  -> IPC: agent:prompt
Electron main or sidecar
  -> OpenRouter request using API key
Renderer
  <- assistant/tool events
```

**Implementation direction:**

- Add an IPC or sidecar endpoint for agent prompts.
- Keep `OPENROUTER_API_KEY` only in the trusted process.
- Stream assistant/tool events back to the renderer.
- Keep renderer state focused on display, input, and approval decisions.

### High: Renderer Can Write Arbitrary Paths Through IPC

- **Status:** Resolved — The `fs:writeTopology` IPC handler and the renderer-side `writeTopologyFile(path, contents)` method have been removed. The main process now owns the topology save path in a module-level variable, set only by `showOpenDialog` / `showSaveDialog`. The renderer sends the document object via `topology:save` / `topology:saveAs` IPC channels; main validates the document shape, enforces the `.onops` extension, serializes the JSON, and writes to the remembered path. No filesystem path crosses the renderer trust boundary. **Follow-up:** enabling the Electron sandbox (`webPreferences.sandbox: true`) remains outstanding and should be verified separately once preload compatibility is confirmed.
- **Severity:** High
- **Area affected:** Electron security, filesystem safety
- **Issue:** The exposed `fs:writeTopology` IPC handler accepts any renderer-provided path and contents.
- **Why it matters:** If the renderer is compromised, that IPC handler becomes a generic filesystem write primitive.

**Concrete example:**

```ts
ipcMain.handle("fs:writeTopology", async (_e, path: string, contents: string) => {
  writeFileSync(path, contents, "utf-8");
});
```

**Suggested fix:**

Main process should own the save path after a user-approved file dialog. The renderer should request `saveTopology(document)` instead of passing arbitrary filesystem paths.

**Example safer API:**

```ts
saveTopology(document: unknown): Promise<void>
saveTopologyAs(document: unknown): Promise<string | null>
```

**Implementation direction:**

- Store the current topology file path in main after `showOpenDialog` or `showSaveDialog`.
- Validate file extension and expected document shape before writing.
- Make the renderer ask main to save the current document, not write an arbitrary path.
- Consider enabling Electron sandbox once preload compatibility is verified.

### Medium: Topology Ingestion Is Too Permissive

- **Status:** Resolved — `TopologyStore.load()` now validates documents with a Pydantic schema (lenient, so cosmetic fields don't break ingest) and returns structured `TopologyWarning` entries instead of silently skipping. Duplicate names keep the first occurrence and emit `error` warnings for the rest; missing vendor / credential / IP, unsupported vendors, and malformed `mgmt_port` each produce a typed warning with `severity`, `code`, `field`, and `node_id`/`node_name`. `/topology` now returns `{ devices_indexed, warnings[] }`. Eight new backend tests cover the cases; 35/35 backend tests pass.
- **Severity:** Medium
- **Area affected:** Backend correctness, topology reliability, agent safety
- **Issue:** The backend topology loader trusts raw dictionaries, silently skips some invalid devices, permits duplicate names to overwrite earlier entries, and can throw on malformed fields.
- **Why it matters:** The agent operates by device name. Duplicate or malformed topology data can cause the wrong device to be indexed, hide a device from execution, or surface unclear runtime errors.

**Concrete example:**

```python
vendor = netops["vendor"]
mgmt_port = int(netops.get("mgmt_port", 22))
devices[name] = Device(...)
```

**Suggested fix:**

Add a Pydantic schema for topology documents and return structured warnings.

**Example warning payload:**

```json
{
  "devices_indexed": 3,
  "warnings": [
    {
      "node": "R1",
      "field": "credential_ref",
      "message": "Real devices require a credential reference"
    }
  ]
}
```

**Implementation direction:**

- Validate node name, vendor, management IP, management port, and credential reference.
- Treat duplicate device names as validation errors or explicit warnings.
- Return warnings to the renderer from `/topology`.
- Show those warnings in a topology status panel.

### Medium: Execution Needs Timeouts And Per-Device Serialization

- **Severity:** Medium
- **Area affected:** Backend reliability, network change safety
- **Issue:** SSH commands run in worker threads, but there is no command timeout, cancellation, or per-device queue. A hung SSH session can occupy a worker indefinitely, and concurrent config batches against one device may race.
- **Why it matters:** Network devices can hang, prompt unexpectedly, or take a long time to respond. Without timeouts and per-device serialization, the user may not understand what is stuck, and config batches may interleave on the same target.

**Suggested fix:**

Add:

- Connect timeout
- Command timeout
- Per-device async lock
- User-visible timeout errors

**Example behavior:**

```text
R1 [config] rejected before execution:
Another config batch is already running on R1.
```

**Implementation direction:**

- Add executor settings for connect timeout and command timeout.
- Maintain a lock keyed by device name.
- Allow concurrent batches to different devices.
- Serialize or reject overlapping batches for the same device, especially config-mode batches.
- Return structured timeout errors to the frontend.

### Medium: Agent Topology Tools Can Mutate Diagram Without Approval

- **Severity:** Medium
- **Area affected:** Agent UX, topology safety, user trust
- **Issue:** Config-mode commands require approval, but destructive diagram edits like `generate_topology` and `remove_items` execute immediately.
- **Why it matters:** Diagram edits do not touch real devices, but the topology is still important user work. Agent-driven deletion or replacement should be visible before it happens.

**Suggested fix:**

Require approval for destructive topology changes:

- Replace topology
- Delete nodes
- Delete links
- Bulk updates

**Example approval copy:**

```text
The agent wants to remove:
- 2 nodes: Branch1, Branch2
- 3 links connected to those nodes

This only changes the local diagram. It does not touch devices.
```

**Implementation direction:**

- Add a `requestTopologyApproval` path separate from config command approval.
- Show before/after summaries for destructive topology tools.
- Keep non-destructive additions immediate or optionally reviewable.
- Make every approved topology edit one undo step.

## User Experience Findings

### Opportunity: Add Operational Readiness States

- **Status:** Resolved — `deriveReadiness(node, backendWarnings)` in `app/src/editor/readiness.ts` merges local field checks with the sidecar's structured warnings into one of `ready`, `fake`, `unconfigured`, `missing_ip`, `missing_credential`, `missing_vendor`, `unsupported_vendor`, `duplicate_name`, or `invalid_mgmt_port`. Each device node renders a colored status dot (amber for indexed-but-unusable, red for not-indexed, grey for fake/unconfigured) with a tooltip; the inspector shows a status pill plus a bulleted reason list at the top of the selected-node view. **Follow-up:** credential-store-locked and last-connection-failed states are deferred to priorities #4 and #6 respectively.
- **Priority:** Opportunity
- **Area affected:** Canvas, inspector, agent reliability
- **Issue:** The canvas shows unconfigured devices with a dashed outline, but users need stronger signals for whether a device can actually be operated on.
- **Why it matters:** A network operator needs to know which devices are reachable, which are missing credentials, and which are safe for agent commands before asking the agent to act.

**Suggested states:**

- `Ready`
- `Missing management IP`
- `Missing credential`
- `Credential store locked`
- `Last connection failed`
- `Unsupported vendor`
- `Fake device`

**Example node badge:**

```text
R1
Ready

SW2
Missing credential

FW1
Connection failed
```

**Suggested fix:**

Add a readiness summary in the inspector and a small status badge on each node.

**Implementation direction:**

- Derive readiness in the topology store or a selector.
- Show a small badge/dot on device nodes.
- Show detailed readiness reasons in the inspector.
- Let the agent preflight selected devices before execution.

### Opportunity: Improve Canvas-Agent Connection

- **Status:** Resolved — Canvas selection is now first-class agent context: `TopologyView.selected_devices` is derived from the Zustand selection in `App.tsx` and surfaced in `list_devices`, and the system prompt instructs the model to default to that scope on ambiguous requests. Agent activity reflects back on the canvas via a new ephemeral `runtimeStatusStore` (`app/src/agent/runtimeStatusStore.ts`) — `run_commands` marks each batch's device `running` before execution and `success`/`failed` after, and `list_devices` flashes a brief `referenced` state on selected devices. `DeviceNode` renders these as a per-status outline (amber `referenced`, pulsing blue `running`, green `success` flash, red `failed` flash); state auto-clears after a few seconds and is fully reset on chat-session switch alongside the pending-approval bubble. Right-click on a device node now shows a **Quick actions on <name>** submenu with vendor-correct templates (Cisco IOS/XE/XR/NX-OS/ASA, Arista EOS, Juniper Junos, Huawei VRP, MikroTik RouterOS, VyOS, Linux, fake) defined in `app/src/agent/quickActions.ts`. Clicking a template calls the sidecar directly — no LLM round-trip — and pushes synthetic `user` + `assistant.toolCall` + `toolResult` entries into `agent.state.messages` so the run appears in chat *and* becomes part of conversation context on the next `agent.prompt()`. Synthetic entries are persisted to the active chat session via the existing `updateActiveMessages` / `persistActive` path, with a `transcriptTick` prop forcing `ChatPanel` to re-render against the mutated state (pi-agent-core's `state.messages` setter does not emit subscriber events on assignment).
- **Priority:** Opportunity
- **Area affected:** Chat UX, canvas UX, agent workflows
- **Issue:** The agent can inspect topology through tools, but the canvas and chat do not yet feel connected from the user's perspective.
- **Why it matters:** Users naturally expect selected devices, highlighted nodes, and chat references to work together.

**Suggested interactions:**

- Select a node, then ask "show interfaces" and have the agent infer the selected device.
- Agent highlights devices it is referencing.
- Command output attaches to device history.
- Right-click node action: `Ask agent about this device`.
- Right-click node action: `Run command on selected devices`.

**Example workflow:**

```text
User selects R1 and R2.
User asks: "check OSPF neighbors"
Agent runs show commands only against selected devices.
Canvas highlights R1 and R2 while the command runs.
```

**Suggested fix:**

Expose selected nodes to the agent context and add canvas highlight state for active agent operations.

**Implementation direction:**

- Add selected devices to the agent's topology context.
- Add a node highlight state for `referenced`, `running`, `success`, and `failed`.
- Add context-menu actions that seed chat with the selected device or command target.

### Opportunity: Richer Config Approval

- **Priority:** Opportunity
- **Area affected:** Agent safety, network change workflow
- **Issue:** The current approval bubble shows commands and approve/reject buttons. For real network changes, approval should feel like a change review.
- **Why it matters:** Network engineers need to understand target scope, risk, readiness, and rollback before approving changes.

**Suggested additions:**

- Target device count
- Commands grouped by device
- Risk level
- Affected interfaces
- Preflight readiness result
- Warnings for missing credentials or unreachable devices
- Optional rollback notes

**Example approval summary:**

```text
Config Change Review

Targets:
- R1: reachable, credential lab-default
- R2: reachable, credential lab-default

Risk:
Medium - interface configuration change

Commands:
R1:
  interface GigabitEthernet0/1
  description Uplink to SW1

Rollback hint:
  interface GigabitEthernet0/1
  no description
```

**Suggested fix:**

Upgrade the approval bubble into a compact review panel with target readiness and grouped command details.

**Implementation direction:**

- Run preflight checks before showing approval.
- Group commands by target device.
- Add warnings for unreachable devices or missing credentials.
- Optionally ask the agent to include rollback hints, but label them as suggestions.

### Opportunity: Add In-App Credential Manager

- **Status:** Resolved — the sidecar now exposes `GET /creds`, `POST /creds`, `PUT /creds/{ref}`, and `DELETE /creds/{ref}` (auth-guarded; plaintext passwords are never echoed back). The renderer ships a `File → Manage credentials…` modal that lists refs with their username, an enable-password indicator, and a "Used by" line derived from the topology, plus per-row Edit / Delete (with inline confirm) / Test. Test reuses the existing `/test_connection` endpoint against a real device that already uses the ref. The menu entry is disabled until the credential store is unlocked, and the inspector's empty-credentials hint now points users at this flow instead of the backend snippet.
- **Priority:** Opportunity
- **Area affected:** Credentials UX, onboarding, operational readiness
- **Issue:** Users can unlock a credential store, but creating and editing credential refs is not available in the UI.
- **Why it matters:** A user should not need backend snippets or manual file manipulation to make real devices usable.

**Suggested fix:**

Add a credential manager panel or modal with:

- List credential refs
- Add credential
- Edit credential
- Delete credential
- Test credential against selected device
- Show which devices use each ref

**Example UI content:**

```text
Credentials

lab-default
Used by: R1, R2, SW1
[Edit] [Delete] [Test]

+ Add Credential
```

**Implementation direction:**

- Add backend endpoints for credential create, update, delete, and list if not already exposed.
- Add a frontend credential manager.
- Show credential usage by scanning topology nodes.
- Make missing credentials actionable from the node inspector.

### Opportunity: Add Persistent Operation History

- **Status:** Resolved — every device-command execution is now recorded to a durable, per-topology audit log. Both execution chokepoints — the `run_commands` agent tool (`app/src/agent/tools.ts`) and canvas right-click quick actions (`app/src/agent/quickActions.ts`) — funnel through a shared `recordOperation()` in a new `app/src/agent/operationHistoryStore.ts` (Zustand). Each `OperationRecord` captures the user request, source (`agent` / `quick_action`), devices, approval decision (`approved` / `rejected` / `not_required`), derived status (`ok` / `partial` / `failed` / `rejected`), wall-clock duration, and the full per-command results (output + per-command `duration_ms`); rejected config batches are recorded too, with no output. Records persist to a single `operations.json` under Electron `userData`, keyed by the `.onops` topology path (same scheme as chat sessions), via `operations:list/save/delete/rebindPath` IPC handlers in `app/electron/main.ts`. Unsaved projects keep in-memory records that rebind to the file on first save. A new **Operations (N)** toolbar button opens a side panel (`app/src/editor/OperationHistoryPanel.tsx`, mirroring `ValidationPanel`) listing the current topology's operations newest-first, each row expandable to grouped per-device commands and output, with device / mode / status filters.
- **Priority:** Opportunity
- **Area affected:** Agent UX, auditability, troubleshooting
- **Issue:** The chat transcript is not enough as an audit trail for network operations.
- **Why it matters:** Operators need to know what was run, when it was run, where it ran, who approved it, and what happened.

**Suggested fix:**

Add an operation history panel with:

- Timestamp
- User request
- Tool call
- Devices
- Commands
- Approval decision
- Result status
- Duration
- Output link/details

**Example entry:**

```text
2026-05-27 16:42
Request: "show routing table on Branch1"
Device: Branch1
Mode: show
Commands: show ip route
Status: OK
Duration: 842 ms
```

**Implementation direction:**

- Record operations whenever agent tools call the sidecar.
- Store history locally, either in app state plus persisted JSON or a small local database later.
- Link history entries back to devices and chat turns.
- Allow filtering by device, mode, status, and date.

### Opportunity: Add Multi-Chat Session Management

- **Status:** Resolved — chat sessions now persist to a single JSON file in Electron `userData`, keyed by the `.onops` topology path that the chat was started against. The renderer owns a Zustand `chatSessionStore` (hydrate / new / switch / rename / delete / persist / rebind), and the Electron main process exposes `chats:list/save/delete/rebindPath` IPC handlers plus a `topology:opened` broadcast so every file open switches the agent panel to a fresh chat for that file. A `File`-menu-style dropdown in `ChatPanel` shows the active chat's title and lists prior chats for the current topology with rename / delete actions and a "+ New chat" entry. Empty placeholder chats are not persisted and are pruned on the next open, so re-opening the same file doesn't litter the sidebar with stubs. Unsaved projects get an ephemeral in-memory chat that migrates to disk on first save (`rebindEphemeralToPath`). The active `Agent` is rebuilt per `activeSessionId` with its transcript seeded from the stored messages, and pending config-mode approvals reset on every chat switch. Titles are LLM-generated by a one-shot call to `openai/gpt-5.4-mini` through the existing sidecar proxy (so no provider key reaches the renderer); generation fires once per session — whichever of "3 completed user→assistant exchanges" or "25 s idle after ≥1 completed exchange" happens first — and a persisted `titleGenerated` flag prevents re-runs (including across restarts, manual renames, and failed attempts).
- **Priority:** Opportunity
- **Area affected:** Agent UX, project context, user workflow
- **Issue:** The app appears to keep one in-memory `Agent` conversation. There is no visible concept of multiple chat threads, chat IDs, saved conversations, switching between conversations, or clearing/resetting the current chat.
- **Why it matters:** Network work often involves multiple investigations or change plans in parallel. Without chat sessions, users cannot separate "troubleshoot Branch1" from "plan firewall change", and a chat may continue carrying context after a different topology file is opened.

**Suggested fix:**

Add agent chat/session management with:

- New chat
- Chat list/sidebar
- Rename chat
- Delete/archive chat
- Clear current chat
- Persisted chat messages
- Per-chat association with a topology file or topology snapshot

**Example UI content:**

```text
Chats

Branch1 routing issue
Last used: 2026-05-27 16:42
Topology: Setup.onops

Firewall NAT change plan
Last used: 2026-05-27 15:10
Topology: Lab.onops

+ New Chat
```

**Expected behavior example:**

```text
User opens Setup.onops and starts "Branch1 routing issue".
User then opens Lab.onops.
The app prompts:
"Start a new chat for Lab.onops or continue the current chat?"
```

**Implementation direction:**

- Introduce a `ChatSession` model with `id`, `title`, `created_at`, `updated_at`, `topology_path`, and `messages`.
- Store sessions locally.
- Create a new `Agent` instance or restore agent state when switching sessions.
- Reset pending approvals when switching chats.
- Clearly label when a chat belongs to a different topology than the currently open file.

### Opportunity: Improve Discoverability

- **Status:** Resolved — A `Ctrl/Cmd+K` command palette (`app/src/editor/CommandPalette.tsx`) provides a searchable, keyboard-drivable launcher for File, Edit, Tools, Canvas (fit view / relayout), credential, and help actions, each row showing its shortcut. A `?` / `F1` help overlay (`app/src/editor/HelpOverlay.tsx`) lists every keyboard shortcut grouped by category, sourced from a shared `app/src/editor/shortcuts.ts` so the palette and overlay never drift. The canvas now renders a non-interactive empty-state hint when there are no nodes, and a single `? Help` toolbar button (its tooltip advertising both `?` and `Ctrl/Cmd+K`) makes these surfaces discoverable. A new store `relayout()` action and a `canvasBridge` fit-view registry back the palette's canvas commands. Tool buttons, the File menu, and context menus already carried tooltips and shortcut hints and were left as-is. **Follow-up:** a first-run/dismissible tour and an inline shortcut cheat-sheet on hover remain optional future polish.
- **Priority:** Opportunity
- **Area affected:** Canvas UX, onboarding, productivity
- **Issue:** The canvas has useful shortcuts and context-menu actions, but many are hidden.
- **Why it matters:** Hidden power features are only useful after users discover them. The editor should teach through normal UI affordances.

**Suggested fix:**

Add:

- Tooltips on toolbar buttons
- Shortcut hints in menus
- Empty-state hints on canvas
- Command palette
- Help overlay

**Example command palette entries:**

```text
New topology
Save topology
Fit view
Relayout topology
Ask agent about selected device
Show operation history
Open credential manager
```

**Implementation direction:**

- Add titles/tooltips to toolbar buttons.
- Add a `?` help button or command palette shortcut.
- Show first-run hints on an empty canvas.
- Keep hints concise and dismissible.

### Opportunity: Topology Validation Panel

- **Status:** Resolved — a new `Issues (N)` toolbar button (`app/src/editor/ValidationPanel.tsx`) opens a side panel grouping `backendWarnings` by severity (Errors / Warnings / Info). The button border turns amber when issues exist; clicking a row calls `setSelection([{ kind: "node", id }])` to jump to the offending node on the canvas.
- **Priority:** Opportunity
- **Area affected:** Canvas, inspector, backend consistency
- **Issue:** Invalid or incomplete topology states are possible, but the user does not get a central explanation.
- **Why it matters:** Users need a single place to understand why the agent cannot act on some devices.

**Suggested fix:**

Add a validation panel or status popover.

**Example validation output:**

```text
Topology Issues

High:
- R1 and R1 duplicate device names. Device names must be unique.

Medium:
- SW1 is missing a credential.
- FW1 has no management IP.

Info:
- 3 fake devices do not require credentials.
```

**Implementation direction:**

- Add frontend validation for immediate canvas feedback.
- Add backend validation during `/topology` ingest.
- Merge both sources into one issue list.
- Link issue rows to the affected node in the canvas.

## Recommended Improvements

### Security And Trust Boundary

- ~~Move provider API key use out of the renderer.~~ (Resolved — sidecar LLM proxy)
- ~~Restrict IPC file writes so main owns approved file paths.~~ (Resolved — main-owned save path + document-based IPC)
- Consider enabling Electron sandbox once preload compatibility is confirmed.
- Keep device credentials and provider credentials out of renderer-accessible globals.

### Validation And Readiness

- ~~Add schema validation for topology documents.~~ (Resolved — Pydantic schema in `topology.py`)
- ~~Return structured warnings from backend topology ingestion.~~ (Resolved — `TopologyWarning[]` on `/topology`)
- ~~Show readiness badges on device nodes.~~ (Resolved — colored dot driven by `deriveReadiness`)
- ~~Add a topology validation panel that links issues to canvas nodes.~~ (Resolved — `ValidationPanel.tsx`)

### Network Execution Reliability

- Add connect and command timeouts.
- Serialize or reject overlapping config batches for the same device.
- Surface timeout and lock errors clearly in the chat and operation history.
- Add backend tests for timeout and per-device lock behavior.

### Agent Workflow

- Add approval for destructive topology edits.
- Upgrade config approval into a change-review panel.
- Add preflight checks before config approval.
- ~~Make selected canvas devices available to the agent.~~ (Resolved — `TopologyView.selected_devices` + system-prompt default)

### Product UX

- ~~Add an in-app credential manager.~~ (Resolved — sidecar CRUD endpoints + File → Manage credentials… modal)
- ~~Add persistent operation history.~~ (Resolved — per-topology `operations.json` + Operations side panel)
- ~~Add multi-chat/session management for the agent.~~ (Resolved — persisted per-topology chat sessions + LLM-generated titles)
- ~~Add canvas-agent highlighting and context actions.~~ (Resolved — runtime-status highlights + per-vendor right-click Quick actions submenu)
- ~~Add tooltips, command palette, help overlay, and first-run empty states.~~ (Resolved — `Ctrl/Cmd+K` command palette, `?`/`F1` help overlay, canvas empty-state hints, shared `shortcuts.ts`)

## Suggested Priority Order

1. ~~Move provider API key out of the renderer.~~ ✅ Resolved
2. ~~Restrict IPC file writes.~~ ✅ Resolved (follow-up: enable Electron sandbox)
3. ~~Add topology validation and readiness warnings.~~ ✅ Resolved
4. ~~Add in-app credential manager.~~ ✅ Resolved
5. Add richer config approval with preflight checks.
6. ~~Add persistent operation history.~~ ✅ Resolved
7. ~~Add multi-chat/session management for the agent.~~ ✅ Resolved
8. ~~Add canvas-agent linking for selected devices and highlights.~~ ✅ Resolved
9. ~~Add discoverability improvements: tooltips, command palette, help overlay.~~ ✅ Resolved

## Verification Performed

The following checks were performed during the review:

```text
backend: python -m pytest
Result: 24 passed

app: npm run typecheck
Result: passed
```

No application source code was changed for this report.
