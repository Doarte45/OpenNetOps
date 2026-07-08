# OpenNetOps V2 Project Review 2

## Executive Summary

This second audit reviewed the current implementation against the first project review's recommendations. The review intentionally excludes prior priority issue 5, richer config approval with preflight checks, because it cannot be tested at the moment and should not be treated as mergeable in this cycle.

The implementation does cover most of the previously resolved items: LLM calls now route through the sidecar proxy, topology save IPC no longer exposes a generic renderer-provided write primitive, topology ingestion returns structured warnings, readiness and validation UI exist, credentials can be managed in-app, operation history and chat sessions persist locally, selected canvas devices are passed to the agent, runtime highlights exist, and discoverability surfaces were added.

The current app is not merge-ready as-is because the frontend typecheck fails. There are also several follow-up issues that should be considered before broad release: `.gns3` open/save behavior can overwrite a GNS3 file with OpenNetOps JSON, backend command execution still lacks timeouts and per-device serialization, destructive topology tools still mutate immediately without approval, Electron sandboxing remains disabled, and the READMEs are now stale relative to the implemented product.

## Verification Performed

The following commands were run during this audit.

```text
cd backend
.\.venv\Scripts\python.exe -m pytest
Result: 42 passed
```

```text
cd app
npm run typecheck
Result: failed

src/agent/ChatPanel.tsx(278,12): error TS2678: Type '"clear"' is not comparable to type '"reasoning" | "model" | "manage" | "new"'.
```

```text
cd repo root
.\backend\.venv\Scripts\python.exe -m pytest
Result: failed during collection

Reason: pytest collected vendored gns3-gui/tests, which requires PyQt6/sip.
```

```text
git status --short
Result before creating this report: clean
```

Static audit searches were also run for:

- OpenRouter/provider key exposure.
- IPC filesystem write channels.
- Topology open/save path handling.
- Executor timeout and per-device locking.
- Destructive topology tools and approval paths.
- Persisted chat and operation IPC validation.
- README staleness.

## Prior Recommendations: Implementation Check

### Provider API Key Removal From Renderer

- **Status:** Mostly implemented.
- **Evidence:** The backend exposes `POST /v1/chat/completions` and injects `OPENROUTER_API_KEY` server-side before forwarding to OpenRouter (`backend/opennetops_backend/main.py:367`, `backend/opennetops_backend/main.py:370`, `backend/opennetops_backend/main.py:379`, `backend/opennetops_backend/main.py:388`). Backend tests assert the proxy injects the real upstream bearer token (`backend/tests/test_chat_proxy.py:97`).
- **Remaining concern:** The renderer still sets `globalThis.process.env.OPENROUTER_API_KEY` and `OPENAI_API_KEY`, but those values are the sidecar bearer token, not the provider key (`app/src/agent/agent.ts:89`, `app/src/agent/agent.ts:90`, `app/src/agent/agent.ts:91`). This keeps provider billing credentials out of the renderer, but the naming is misleading and worth documenting or wrapping to avoid future regressions.
- **Verdict:** Acceptable for the prior recommendation.

### IPC Topology Save Hardening

- **Status:** Partially implemented with one important regression risk.
- **Evidence:** The preload API exposes document-based save methods instead of arbitrary renderer-provided write methods (`app/electron/preload.ts:56`, `app/electron/preload.ts:58`). Main process validates document shape and writes JSON from `writeDoc()` (`app/electron/main.ts:44`). `topology:save` and `topology:saveAs` own the dialog-selected path and enforce `.onops` when the save dialog is used (`app/electron/main.ts:180`, `app/electron/main.ts:193`, `app/electron/main.ts:201`, `app/electron/main.ts:213`).
- **Remaining concern:** Opening any topology-supported file sets `currentTopologyPath` directly to the opened path (`app/electron/main.ts:160`, `app/electron/main.ts:172`). Because the open dialog allows `.gns3` files (`app/electron/main.ts:162`), a subsequent plain Save can write OpenNetOps JSON to the `.gns3` path via `writeDoc(currentTopologyPath, doc)` (`app/electron/main.ts:195`). See new finding ONO2-02.
- **Verdict:** The generic filesystem write primitive is resolved, but `.gns3` path handling needs a fix before this area is fully safe.

### Topology Ingestion Validation And Structured Warnings

- **Status:** Implemented.
- **Evidence:** `TopologyStore.load()` validates documents through Pydantic models and returns `(devices_indexed, warnings)` without raising on malformed input (`backend/opennetops_backend/topology.py:38`, `backend/opennetops_backend/topology.py:97`, `backend/opennetops_backend/topology.py:100`). `/topology` returns `devices_indexed` and warning objects (`backend/opennetops_backend/main.py:116`, `backend/opennetops_backend/main.py:323`, `backend/opennetops_backend/main.py:324`). Tests cover duplicate names, missing credentials, fake devices, malformed management ports, unsupported vendors, missing vendors, and missing management IPs (`backend/tests/test_topology.py:82`, `backend/tests/test_topology.py:104`, `backend/tests/test_topology.py:122`, `backend/tests/test_topology.py:131`, `backend/tests/test_topology.py:153`, `backend/tests/test_topology.py:171`, `backend/tests/test_topology.py:183`).
- **Verdict:** Acceptable.

### Readiness Badges And Validation Panel

- **Status:** Implemented with severity polish needed.
- **Evidence:** Readiness is derived from local node config plus backend warnings (`app/src/editor/readiness.ts:55`, `app/src/editor/readiness.ts:61`). Device nodes render readiness dots (`app/src/editor/DeviceNode.tsx:66`), and the inspector shows readiness details (`app/src/editor/Inspector.tsx:76`, `app/src/editor/Inspector.tsx:96`). `ValidationPanel` groups backend warnings and can focus the affected node (`app/src/editor/ValidationPanel.tsx:15`, `app/src/editor/ValidationPanel.tsx:23`, `app/src/editor/ValidationPanel.tsx:39`).
- **Remaining concern:** Backend `missing_credential` and `missing_vendor` are `error` warnings that prevent indexing, but their readiness dots use the warning color rather than the error color (`app/src/app.css:249`, `app/src/app.css:250`, `app/src/app.css:251`). See new finding ONO2-05.
- **Verdict:** Functionally implemented; visual severity should be aligned.

### Credential Manager

- **Status:** Implemented.
- **Evidence:** Backend credential CRUD endpoints exist (`backend/opennetops_backend/main.py:248`, `backend/opennetops_backend/main.py:258`, `backend/opennetops_backend/main.py:279`, `backend/opennetops_backend/main.py:308`) and are covered by API tests (`backend/tests/test_creds_api.py:28`, `backend/tests/test_creds_api.py:36`, `backend/tests/test_creds_api.py:42`, `backend/tests/test_creds_api.py:66`, `backend/tests/test_creds_api.py:82`). The renderer has a credential manager modal (`app/src/credentials/CredentialManagerModal.tsx:27`) wired into the app command/menu flow (`app/src/App.tsx:656`, `app/src/App.tsx:706`, `app/src/editor/FileMenu.tsx:77`). It can list, create, update, delete, and test credentials (`app/src/credentials/CredentialManagerModal.tsx:64`, `app/src/credentials/CredentialManagerModal.tsx:83`, `app/src/credentials/CredentialManagerModal.tsx:200`, `app/src/credentials/CredentialManagerModal.tsx:233`, `app/src/credentials/CredentialManagerModal.tsx:256`).
- **Verdict:** Acceptable.

### Operation History Persistence

- **Status:** Implemented.
- **Evidence:** `recordOperation()` creates persisted operation records (`app/src/agent/operationHistoryStore.ts:147`, `app/src/agent/operationHistoryStore.ts:161`). Both agent command execution and quick actions call it (`app/src/agent/tools.ts:269`, `app/src/agent/tools.ts:289`, `app/src/agent/tools.ts:305`, `app/src/agent/quickActions.ts:193`). Electron main validates and persists operation records through dedicated IPC handlers (`app/electron/main.ts:383`, `app/electron/main.ts:406`, `app/electron/main.ts:410`, `app/electron/main.ts:419`, `app/electron/main.ts:427`).
- **Verdict:** Acceptable.

### Multi-Chat Session Management

- **Status:** Implemented.
- **Evidence:** The renderer has a `useChatSessions` store with hydrate, new, switch, rename, remove, persist, rebind, and title-generation state (`app/src/agent/chatSessionStore.ts:68`, `app/src/agent/chatSessionStore.ts:83`, `app/src/agent/chatSessionStore.ts:210`). The app hydrates and creates/switches chats by topology path (`app/src/App.tsx:249`, `app/src/App.tsx:297`, `app/src/App.tsx:313`). Electron main validates and persists chat sessions through IPC (`app/electron/main.ts:273`, `app/electron/main.ts:287`, `app/electron/main.ts:291`, `app/electron/main.ts:300`, `app/electron/main.ts:308`).
- **Verdict:** Acceptable.

### Canvas-Agent Selected-Device Context And Runtime Highlighting

- **Status:** Implemented.
- **Evidence:** The app passes selected canvas devices into the agent topology view (`app/src/App.tsx:208`). `list_devices` reports selected devices and marks them referenced (`app/src/agent/tools.ts:322`, `app/src/agent/tools.ts:351`, `app/src/agent/tools.ts:356`). `run_commands` marks devices running, success, or failed (`app/src/agent/tools.ts:283`, `app/src/agent/tools.ts:287`, `app/src/agent/tools.ts:304`). Runtime status is a dedicated store (`app/src/agent/runtimeStatusStore.ts:3`, `app/src/agent/runtimeStatusStore.ts:24`), and device nodes read it (`app/src/editor/DeviceNode.tsx:21`). Quick actions are available from the canvas context menu (`app/src/editor/Canvas.tsx:807`, `app/src/editor/CanvasContextMenu.tsx:131`, `app/src/editor/CanvasContextMenu.tsx:138`).
- **Verdict:** Acceptable.

### Discoverability Improvements

- **Status:** Implemented.
- **Evidence:** The command palette and help overlay are present (`app/src/editor/CommandPalette.tsx:23`, `app/src/editor/HelpOverlay.tsx:10`). Shortcuts are centralized (`app/src/editor/shortcuts.ts:1`). App-level shortcuts open the palette and help (`app/src/App.tsx:611`, `app/src/App.tsx:654`, `app/src/App.tsx:658`, `app/src/App.tsx:676`). The canvas includes an empty-state hint (`app/src/editor/Canvas.tsx:789`).
- **Verdict:** Acceptable.

## Deferred / Excluded Item

### Prior Priority Issue 5: Richer Config Approval With Preflight Checks

- **Status:** Deferred and excluded from merge readiness.
- **Reason:** The user explicitly requested that this item be excluded because it cannot be tested at the moment.
- **Current state:** Config-mode command batches still use the existing approval bubble path (`app/src/agent/tools.ts:260`, `app/src/agent/tools.ts:266`, `app/src/App.tsx:234`). There is no richer change-review panel with preflight reachability/readiness results in this audit scope.
- **Merge treatment:** Do not block this audit on issue 5, but do not merge issue 5 as complete.

## New Findings

### ONO2-01 High: Frontend Typecheck Fails On Stale `/clear` Branch

- **Status:** Resolved (2026-06-25, Thread 1). Removed the stale `case "clear"` branch in `app/src/agent/ChatPanel.tsx`; `/clear` continues to work as a hidden alias dispatching through `kind: "new"`. `cd app && npm run typecheck` now passes.
- **Area:** Frontend build health, chat commands.
- **Evidence:** `npm run typecheck` fails with:

```text
src/agent/ChatPanel.tsx(278,12): error TS2678: Type '"clear"' is not comparable to type '"reasoning" | "model" | "manage" | "new"'.
```

- **Details:** `SlashCommand.kind` is now `"model" | "reasoning" | "manage" | "new"` (`app/src/agent/chatCommands.ts:11`). The `/clear` command is represented as a hidden alias with `kind: "new"` (`app/src/agent/chatCommands.ts:24`). `ChatPanel.runCommand()` still has a `case "clear"` branch (`app/src/agent/ChatPanel.tsx:278`), which TypeScript correctly identifies as unreachable.
- **Impact:** The app is not typecheck-clean and should not be merged as-is.
- **Suggested fix:** Remove the stale `case "clear"` branch or restore `"clear"` to the union intentionally. Since `/clear` now aliases to `/new`, removing the stale branch appears to be the smaller fix.

### ONO2-02 Medium: Opening `.gns3` Can Lead To Plain Save Overwriting It With `.onops` JSON

- **Status:** Resolved (2026-06-27, Thread 2). `dialog:openTopology` now only adopts the opened path when it ends in `.onops`; any other file (e.g. an imported `.gns3`) leaves `currentTopologyPath` null so the next Save is forced through the Save-As dialog with an `.onops` default (`app/electron/main.ts`). The renderer mirrors this: imported files load with a null path and bind their chat session to null, so Save promotes them to a fresh `.onops` (`app/src/App.tsx`). The original `.gns3` is never overwritten.
- **Area:** File safety, import/export behavior.
- **Evidence:** The open dialog allows `.gns3` files (`app/electron/main.ts:162`) and assigns the opened path to `currentTopologyPath` unchanged (`app/electron/main.ts:172`). Plain Save writes the OpenNetOps document to `currentTopologyPath` (`app/electron/main.ts:195`). The `.onops` extension is enforced only when the save dialog path is created (`app/electron/main.ts:193`, `app/electron/main.ts:213`), not when a `.gns3` file was opened.
- **Impact:** A user can open a GNS3 file, make changes, press Save, and overwrite the original `.gns3` project with OpenNetOps JSON.
- **Suggested fix:** Treat `.gns3` as import-only: after opening it, leave `currentTopologyPath` null or set an imported flag so the next Save must go through Save As with a `.onops` target.

### ONO2-03 Medium: Executor Still Lacks Timeouts And Per-Device Serialization

- **Status:** Resolved (2026-07-05, after review 3). `ConnectHandler` now gets `conn_timeout`, `send_command`/`send_config_set` get `read_timeout`, real-device execution is wrapped in an `asyncio.wait_for` backstop, and a per-device `asyncio.Lock` serializes batches against the same device. The `/test_connection` probe got the same timeout treatment. Six new tests; backend suite: 50 passed.
- **Area:** Backend reliability, network change safety.
- **Evidence:** Executor concurrency is bounded only by a global semaphore (`backend/opennetops_backend/executor.py:172`). Real command execution is run through `asyncio.to_thread()` with no `asyncio.wait_for()` or per-device lock (`backend/opennetops_backend/executor.py:203`). `ConnectHandler` is called without explicit connect/read/command timeout parameters in executor code (`backend/opennetops_backend/executor.py:22`, `backend/opennetops_backend/executor.py:30`). Static search found no `Lock`, `wait_for`, `conn_timeout`, `read_timeout`, or command timeout support in executor code.
- **Impact:** A hung SSH session can occupy a worker indefinitely, and overlapping config batches against the same device can race or interleave.
- **Suggested fix:** Add executor settings for connect timeout and command timeout, wrap worker execution in timeout handling, and serialize or reject overlapping config batches per device.

### ONO2-04 Medium: Destructive Topology Agent Tools Still Mutate Without Approval

- **Status:** Resolved (2026-07-05, after review 3, together with ONO3-04). `generate_topology` (on a non-empty canvas), `remove_items`, and `relayout` now gate on the same in-UI approval flow as config-mode `run_commands`, with a structured before/after summary rendered by `ApprovalBubble`; reject leaves the diagram untouched, approve applies as a single undo entry (new `removeNodesAndLinks` store method; `update_node` also batched into one entry).
- **Area:** Agent safety, topology data loss prevention.
- **Evidence:** Approval is only checked for `run_commands` config batches (`app/src/agent/tools.ts:260`, `app/src/agent/tools.ts:266`). `generate_topology` directly calls `store.replaceTopology()` (`app/src/agent/tools.ts:364`, `app/src/agent/tools.ts:391`). `remove_items` directly removes links and nodes (`app/src/agent/tools.ts:471`, `app/src/agent/tools.ts:506`, `app/src/agent/tools.ts:507`). `relayout` also calls `replaceTopology()` immediately (`app/src/agent/tools.ts:552`, `app/src/agent/tools.ts:561`).
- **Impact:** The agent can replace or delete local diagram work without an explicit review step. Undo may help, but this still violates the prior recommendation for destructive topology edit approval.
- **Suggested fix:** Add a topology-edit approval path for replacement, deletion, and bulk mutations, with before/after summaries and a single undo entry after approval.

### ONO2-05 Low/Medium: Readiness Dot Severity Does Not Fully Match Backend Error Severity

- **Status:** Resolved (2026-06-25, Thread 1). `.readiness-dot.missing_credential` and `.readiness-dot.missing_vendor` now use `var(--err)` in `app/src/app.css`, so all four backend `severity="error"` states render red; `missing_ip` and `invalid_mgmt_port` remain amber as genuine warnings.
- **Area:** Canvas UX, operational readiness.
- **Evidence:** Backend emits `severity="error"` for missing vendor, unsupported vendor, missing credential, and duplicate name (`backend/opennetops_backend/topology.py:148`, `backend/opennetops_backend/topology.py:161`, `backend/opennetops_backend/topology.py:179`, `backend/opennetops_backend/topology.py:230`). CSS renders unsupported vendor and duplicate name as error color, but missing credential and missing vendor as warning color (`app/src/app.css:249`, `app/src/app.css:250`, `app/src/app.css:251`, `app/src/app.css:253`, `app/src/app.css:254`).
- **Impact:** The canvas may understate some not-indexed backend error states.
- **Suggested fix:** Align readiness colors with backend severity, or explicitly document why missing credential/vendor are intentionally amber even though backend treats them as indexing errors.

### ONO2-06 Low: README Documentation Is Stale

- **Status:** Resolved (2026-07-04, Thread 5). All three READMEs rewritten to describe the shipped product. The root `README.md` now documents the integrated topology editor + agent workflow (canvas, credential manager, chat sessions, operation history, validation panel, command palette), the in-app OpenRouter key flow (safeStorage-encrypted, pushed to the sidecar — explicitly *not* a `.env`), and correct per-directory test commands. `app/README.md` drops the Phase 2/"NOT here yet" framing and describes the current editor/agent/credentials/Electron-main surfaces. `backend/README.md` documents the full endpoint table (credential CRUD, `/config/openrouter-key`, `/v1/chat/completions` proxy, structured `/topology` warnings), points credential creation at `File → Manage credentials…`, and warns that pytest must run from `backend/` (root collection pulls in vendored `gns3-gui` tests).
- **Area:** Developer onboarding, project accuracy.
- **Evidence:** The root README still says `app/` is "Phase 2" and marks Phase 3 and Phase 4 incomplete (`README.md:22`, `README.md:42`, `README.md:43`, `README.md:44`). `app/README.md` still says topology canvas and credential manager UI are not present (`app/README.md:30`, `app/README.md:40`, `app/README.md:41`). `backend/README.md` still tells users to wait for the credential-manager UI or use a manual snippet (`backend/README.md:48`).
- **Impact:** New contributors may run obsolete setup flows and misunderstand what has been implemented.
- **Suggested fix:** Update READMEs to reflect the current canvas, credential manager, chat sessions, operation history, validation panel, and correct test commands.

### ONO2-07 Low: Electron Sandbox Remains Disabled

- **Status:** Resolved (2026-06-27, Thread 2). `BrowserWindow` now runs with `sandbox: true` alongside the existing `contextIsolation: true` / `nodeIntegration: false` (`app/electron/main.ts`). The preload (`app/electron/preload.ts`) only uses `contextBridge`/`ipcRenderer`, both sandbox-compatible, so no preload changes were needed; all IPC surfaces (sidecar, open/save, credential manager, chat sessions, operation history, model settings) were verified working under the sandbox.
- **Area:** Electron hardening.
- **Evidence:** BrowserWindow uses `contextIsolation: true` and `nodeIntegration: false`, but `sandbox` is still `false` (`app/electron/main.ts:137`, `app/electron/main.ts:138`, `app/electron/main.ts:139`).
- **Impact:** This was already called out as a follow-up in the first review. It is not a new regression, but it remains an outstanding hardening item.
- **Suggested fix:** Test preload compatibility with `sandbox: true`, then enable it if compatible.

### ONO2-08 Low: Backend Test Command Is Easy To Run From The Wrong Directory — RESOLVED

- **Status:** Resolved (2026-07-08). Root `pytest.ini` limits collection to
  `backend/tests` (and repeats `asyncio_mode = auto`, since a root ini
  overrides `backend/pyproject.toml` for root-invoked runs).
- **Area:** Developer experience, CI readiness.
- **Evidence:** Running `.\backend\.venv\Scripts\python.exe -m pytest` from the repo root collects vendored `gns3-gui/tests` and fails on missing PyQt6/sip. Running `.\.venv\Scripts\python.exe -m pytest` from `backend/` passes.
- **Impact:** Developers and CI can get misleading failures unrelated to OpenNetOps backend code.
- **Suggested fix:** Add pytest collection limits, a root `pytest.ini`, or clearer top-level test commands that avoid `gns3-gui/tests`.

## General App Audit Notes

- The sidecar boundary is much stronger than in the first review: credentials and provider keys are not directly handed to arbitrary renderer code paths, and the backend has meaningful unit coverage.
- IPC persistence for chats and operations validates top-level record shape before writing (`app/electron/main.ts:273`, `app/electron/main.ts:383`). This is good enough for the current local app, though deeper validation of opaque message and batch payloads could be added later.
- The current frontend lacks automated UI tests for the new interaction-heavy areas: credential manager, chat sessions, operation history, validation panel, command palette, and destructive topology tools. The typecheck failure makes this more important before further feature work.
- The backend tests are healthy when run from the intended directory, but the executor reliability gaps are not represented in tests because timeout and per-device lock behavior does not exist yet.
- The product has moved beyond the phase labels in the READMEs. Documentation should now describe the app as an integrated topology editor plus agent workflow, not just the earlier sidecar/chat slices.

## Merge Readiness

Current status: **not merge-ready** (the original typecheck blocker is resolved; non-blocking follow-ups in Threads 2–5 remain).

Blocking reason:

- ~~`npm run typecheck` fails in `app/src/agent/ChatPanel.tsx`.~~ Resolved in Thread 1 (2026-06-25) — typecheck now passes.

Non-blocking for this specific audit, but should remain tracked:

- Richer config approval with preflight checks is explicitly deferred and excluded.
- Execution timeouts and per-device serialization remain unresolved.
- Destructive topology edit approval remains unresolved.
- ~~Electron sandbox remains disabled.~~ Resolved in Thread 2 (2026-06-27) — `sandbox: true` enabled.
- ~~README documentation is stale.~~ Resolved in Thread 5 (2026-07-04) — all three READMEs rewritten.

Backend status:

- Backend tests pass with the intended command from `backend/`: `42 passed`.

## Recommended Next Priority Order

1. ~~Fix the frontend typecheck failure in `ChatPanel.tsx`.~~ Done (Thread 1, 2026-06-25).
2. ~~Fix `.gns3` import/save behavior so plain Save cannot overwrite a GNS3 project with OpenNetOps JSON.~~ Done (Thread 2, 2026-06-27).
3. Add executor connect/command timeout support and per-device config serialization or rejection.
4. Add approval for destructive topology tools: replace topology, delete nodes/links, and bulk mutations.
5. ~~Update root, app, and backend READMEs to match current functionality and correct test commands.~~ Done (Thread 5, 2026-07-04).
6. ~~Revisit readiness severity mapping so canvas status colors match backend severity.~~ Done (Thread 1, 2026-06-25).
7. ~~Test and enable Electron sandbox if preload compatibility allows it.~~ Done (Thread 2, 2026-06-27).
8. Return to richer config approval with preflight checks when it becomes testable.

## Public API / Interface Impact

This audit made no application, backend, schema, IPC, or TypeScript API changes. It only adds the second review documentation artifacts:

- `docs/project-review-2.md`
- `docs/project-review-2.html`

## Remediation Plan — Work Threads

This section turns the findings above into executable work units. Each thread is
self-contained: a fresh session can pick up a single thread from this document
alone, without re-reading the rest of the review. The eight findings are grouped
into **five threads, not eight** — grouping is driven by (1) findings that touch
the *same file* (forced grouping to avoid merge conflicts) and (2) domain
cohesion and risk/size.

**How to use:** in a new session, say e.g. *"Execute Thread 2 from
`docs/project-review-2.md`."* Land Thread 1 first; Threads 2–4 can run in
parallel; Thread 5 last. Prior priority issue 5 (richer config approval) is
out of scope for every thread.

### Thread 1 — Frontend unblock + polish — DO FIRST — RESOLVED (2026-06-25)

- **Status:** Resolved. Both findings fixed; `cd app && npm run typecheck` passes.
- **Findings:** ONO2-01 (merge blocker), ONO2-05.
- **Files:** `app/src/agent/ChatPanel.tsx`, `app/src/app.css`.
- **Fix:**
  - ONO2-01: remove the stale `case "clear"` branch in
    `app/src/agent/ChatPanel.tsx:278`. `SlashCommand.kind` no longer includes
    `"clear"` (`app/src/agent/chatCommands.ts:11`); `/clear` is now a hidden
    alias with `kind: "new"` (`app/src/agent/chatCommands.ts:24`), so the branch
    is unreachable. Deleting it is the smaller, correct fix.
  - ONO2-05: in `app/src/app.css` (lines ~249–254), move
    `.readiness-dot.missing_credential` and `.readiness-dot.missing_vendor` from
    `var(--warn)` to `var(--err)` so they match the backend `severity="error"`
    emitted at `backend/opennetops_backend/topology.py:148,179`. Leave
    `missing_ip` / `invalid_mgmt_port` as warning color.
- **Dependencies:** none. This is the blocker — land it before the others so
  they rebase onto a clean typecheck.
- **Verify:** `cd app && npm run typecheck` passes; on a node missing
  credential/vendor the readiness dot renders red, not amber.

### Thread 2 — Electron file safety + hardening — RESOLVED (2026-06-27)

- **Status:** Resolved. Both findings fixed and verified; `cd app && npm run typecheck` passes and all IPC surfaces work under `sandbox: true`.
- **Findings:** ONO2-02, ONO2-07.
- **Files:** `app/electron/main.ts` (single file — this is *why* they share a
  thread; splitting guarantees a merge conflict).
- **Fix:**
  - ONO2-02: treat `.gns3` as import-only. The open dialog allows `.gns3`
    (`app/electron/main.ts:162`) and currently sets `currentTopologyPath` to the
    opened path (`:172`), so a later plain Save writes OpenNetOps JSON there
    (`:195`). After opening a non-`.onops` file, leave `currentTopologyPath`
    null (or set an `imported` flag) so the next Save is forced through Save As
    with an `.onops` target.
  - ONO2-07: flip `sandbox: false` to `true` (`app/electron/main.ts:139`) and
    confirm the preload (`app/electron/preload.ts`) still functions; if a preload
    API breaks under sandbox, resolve it or document why sandbox must stay off.
- **Dependencies:** none beyond Thread 1 landing first (rebase only).
- **Verify:** open a `.gns3`, edit, press Save → must prompt Save As with an
  `.onops` default; the original `.gns3` is untouched on disk. App still launches
  and all IPC works with `sandbox: true`.

### Thread 3 — Backend executor reliability + test hygiene — RESOLVED

- **Status:** Resolved. ONO2-03 fixed 2026-07-05 (see status above); ONO2-08 (root `pytest.ini`) fixed 2026-07-08.
- **Findings:** ONO2-03 (substantial), ONO2-08.
- **Files:** `backend/opennetops_backend/executor.py`, plus a new root
  `pytest.ini` (or `pyproject`/`conftest` collection config) and new tests under
  `backend/tests/`.
- **Fix:**
  - ONO2-03: executor concurrency is currently bounded only by a global
    semaphore (`backend/opennetops_backend/executor.py:172`) and real execution
    runs through `asyncio.to_thread()` with no timeout or per-device lock
    (`:203`); `ConnectHandler` (`:22`, `:30`) gets no explicit timeouts. Add
    configurable connect/command timeouts, wrap worker execution in
    `asyncio.wait_for`, and serialize (or reject) overlapping config batches per
    device with a per-device lock. Add unit tests for timeout behavior and
    per-device serialization/rejection.
  - ONO2-08: add a root `pytest.ini` (or equivalent) that limits collection to
    `backend/tests` so running pytest from the repo root no longer collects
    vendored `gns3-gui/tests` (which needs PyQt6/sip and fails).
- **Dependencies:** none. Fully disjoint from Threads 1/2/4.
- **Verify:** `cd backend && .\.venv\Scripts\python.exe -m pytest` passes
  including the new timeout / per-device tests; `pytest` run from the repo root
  no longer fails on missing PyQt6.

### Thread 4 — Agent destructive-edit approval — standalone — RESOLVED (2026-07-05)

- **Status:** Resolved. See ONO2-04 status above; no `app/src/app.css` changes were needed (the existing approval-bubble styles cover the new topology branch).
- **Findings:** ONO2-04.
- **Files:** `app/src/agent/tools.ts` (and likely a small approval UI component
  + minor `app/src/app.css` additions).
- **Fix:** approval is currently checked only for config-mode `run_commands`
  (`app/src/agent/tools.ts:260,266`). Add a topology-edit approval path covering
  `generate_topology` (`:364,391`), `remove_items` (`:471,506,507`), and
  `relayout` (`:552,561`). Show a before/after summary, and on approval apply the
  change as a single undo entry; on reject, leave the diagram unchanged.
- **Dependencies:** isolated by design (largest surface, most likely to grow).
  Only overlap risk is `app/src/app.css` vs Thread 1's color edit — a trivial
  rebase if both add CSS.
- **Verify:** triggering `generate_topology` / `remove_items` / `relayout`
  surfaces an approval step; reject leaves the diagram untouched; approve creates
  exactly one undo entry.

### Thread 5 — Docs — DO LAST — RESOLVED (2026-07-04)

- **Status:** Resolved. All three READMEs rewritten to match the shipped app (see ONO2-06 status above). Note: Thread 5 landed before Thread 3, so the READMEs document the *current* per-directory pytest command and warn about root collection; if Thread 3 later adds a root `pytest.ini`, refresh that note.
- **Findings:** ONO2-06.
- **Files:** `README.md`, `app/README.md`, `backend/README.md`.
- **Fix:** update the READMEs to describe the shipped product — integrated
  topology editor plus agent workflow (canvas, credential manager, chat
  sessions, operation history, validation panel) — and correct the test
  commands. Specific stale spots: `README.md:22,42,43,44`;
  `app/README.md:30,40,41`; `backend/README.md:48`.
- **Dependencies:** do this **last** so it reflects the final state, including
  the corrected pytest command established in Thread 3.
- **Verify:** READMEs read true against the implemented features, and every
  documented setup/test command actually runs clean.

### Sequencing summary

1. **Thread 1 first, alone** — unblocks typecheck.
2. **Threads 2, 3, 4 in parallel** — disjoint file sets
   (`electron/main.ts` / `backend/executor.py` / `agent/tools.ts`).
3. **Thread 5 last** — captures the end state.
