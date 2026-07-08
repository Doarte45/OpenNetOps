# OpenNetOps V2 Project Review 3

## Executive Summary

This third audit verified the current implementation against the two prior
reviews (`project-review.md`, `project-review-2.md`) and searched for new
issues in the backend, the Electron main process, and the renderer agent
layer.

The prior remediation work has held up well: the sidecar LLM proxy, the
main-owned save path, `.gns3` import-only handling, the Electron sandbox,
topology ingest validation, readiness UI, credential manager, chat sessions,
operation history, and discoverability surfaces are all present and working
as documented.

Two things were broken or stale at the start of this audit and were **fixed
during it**: the recent in-app API key change (commit `d06d0f9`) had broken a
backend chat-proxy test (ONO3-01), and the READMEs were stale (ONO2-06). Both
suites are now green.

The most significant remaining risks are unchanged in kind but sharper in
detail: the executor still has no timeouts or per-device serialization
(ONO2-03 — since resolved, 2026-07-05), destructive agent topology tools still mutate without approval
(ONO2-04), the sidecar has no crash recovery — a sidecar restart silently
loses the LLM key, the auth token, and the unlocked credential store
(ONO3-02 — since resolved, 2026-07-08) — and the user's `.onops` file is the
only persisted artifact written non-atomically (ONO3-03 — since resolved,
2026-07-08).

## Verification Performed

```text
cd app
npm run typecheck
Result: passed

cd backend
.\.venv\Scripts\python.exe -m pytest
Result before this audit's fix: 41 passed, 1 failed (test_chat_proxy.py)
Result after fix: 44 passed
```

Static audit reads covered: `backend/opennetops_backend/{main,executor,topology,creds}.py`,
`app/electron/{main,preload}.ts`, `app/src/agent/{tools,agent,chatSessionStore,operationHistoryStore}.ts`,
`app/src/lib/sidecar.ts`, and the history paths of `app/src/editor/topologyStore.ts`.

## Prior Findings: Status Check

| Finding | Status |
| --- | --- |
| Review 1 priorities 1–4, 6–9 | Resolved (verified in review 2; still true) |
| Review 1 priority 5 — richer config approval + preflight | Still deferred by user decision |
| ONO2-01 — typecheck failure | Resolved; `npm run typecheck` passes |
| ONO2-02 — `.gns3` overwrite on Save | Resolved; non-`.onops` opens leave `currentTopologyPath` null (`app/electron/main.ts:163`) |
| ONO2-03 — executor timeouts + per-device locks | **Resolved after this audit** (2026-07-05) — see below |
| ONO2-04 — destructive topology tools without approval | **Resolved after this audit** (2026-07-05) — see below |
| ONO2-05 — readiness dot severity | Resolved |
| ONO2-06 — stale READMEs | **Resolved during this audit** (2026-07-04) — all three READMEs rewritten, including the now-incorrect `.env` key instructions |
| ONO2-07 — Electron sandbox | Resolved; `sandbox: true` (`app/electron/main.ts:126`) |
| ONO2-08 — pytest root collection | **Resolved after this audit** (2026-07-08) — root `pytest.ini` limits collection to `backend/tests` (and repeats `asyncio_mode = auto`, since a root ini overrides `backend/pyproject.toml` for root-invoked runs) |

### ONO2-03 (resolved 2026-07-05) — additional evidence

- **Status:** Resolved (2026-07-05). `ConnectHandler` now gets `conn_timeout`,
  every `send_command`/`send_config_set` gets `read_timeout`, real-device
  execution is wrapped in an `asyncio.wait_for` backstop that returns a normal
  `ok=false` "timed out" batch result, and a per-device `asyncio.Lock` prevents
  overlapping SSH sessions against the same device. The `/test_connection`
  probe got the same treatment (`conn_timeout` + `TEST_CONNECTION_TIMEOUT`
  backstop) and now routes through `executor._connect_handler()` so tests can
  patch it. Six new tests (`backend/tests/test_executor.py`,
  `backend/tests/test_test_connection.py`); backend suite: 50 passed.

Original evidence — concurrency was bounded only by a global semaphore
(`backend/opennetops_backend/executor.py:172`), execution ran through
`asyncio.to_thread()` with no `asyncio.wait_for()` (`executor.py:203`), and
`ConnectHandler` got no `conn_timeout` / `read_timeout`
(`executor.py:76-84`). New detail: the `/test_connection` probe had the same
gap — `ConnectHandler` with no timeouts inside `asyncio.to_thread`
(`backend/opennetops_backend/main.py:366-382`), so a black-holed host could
hang a "Test" click in the credential manager indefinitely.

### ONO2-04 (resolved 2026-07-05)

- **Status:** Resolved (2026-07-05), together with ONO3-04. `generate_topology`
  (when the canvas is non-empty), `remove_items`, and `relayout` now gate on
  the same in-UI approval flow as config-mode `run_commands`:
  `ApprovalRequest` became a discriminated union
  (`kind: "commands" | "topology"`) carrying a structured before/after
  `TopologyChangeSummary` (counts, removed/added node names and link labels,
  including links implicitly removed with their nodes), rendered by a second
  branch in `ApprovalBubble`. Reject throws and leaves the diagram untouched;
  approve applies the change as a single undo entry. The agent system prompt
  tells the model not to double-ask in prose. Topology approvals are
  deliberately not recorded in the operation history store (that remains a
  device-operations audit log).

Original evidence: `generate_topology` (`app/src/agent/tools.ts:391`),
`remove_items` (`tools.ts:506-507`), and `relayout` (`tools.ts:561`) mutated
immediately. Related finding ONO3-04 below made the undo story worse than
review 2 assumed.

## New Findings

### ONO3-01 High: In-App API Key Change Broke The Chat-Proxy Test — RESOLVED DURING AUDIT

- **Status:** Resolved (2026-07-04). `backend/tests/test_chat_proxy.py` rewritten: the key is now pushed via `POST /config/openrouter-key` before asserting injection; new tests cover set/clear semantics and that `OPENROUTER_API_KEY` in the environment is *ignored* (now intended behavior). 44/44 backend tests pass.
- **Area:** Backend build health, LLM proxy.
- **Evidence:** Commit `d06d0f9` moved the key source from the environment to an in-memory value set by `POST /config/openrouter-key` (`backend/opennetops_backend/main.py:60`, `main.py:234-245`, `main.py:400`), but `test_injects_provider_key_and_streams_response` still did `monkeypatch.setenv("OPENROUTER_API_KEY", ...)` and got a 503.
- **Impact:** The backend suite was red; the regression shipped without the tests being run.
- **Lesson:** Run `pytest` + `typecheck` before every commit that touches the key path — this is the second time in two audits a landed commit broke a suite.

### ONO3-02 Medium: No Sidecar Crash Recovery — Key, Token, And Credentials Silently Lost — RESOLVED

- **Status:** Resolved (2026-07-08). Main now auto-respawns a crashed sidecar
  with exponential backoff (500ms base, 10s cap; counter reset on a successful
  announce) and gives up with a broadcast `sidecar:failed` after 3 consecutive
  never-announced startups. Because the sidecar prints its announce line
  *before* uvicorn listens, main polls `/healthz` first, then re-pushes the
  stored OpenRouter key (with connection-retry) and broadcasts
  `sidecar:restarted {port, token}`. The renderer rebuilds its `SidecarClient`
  (which also recreates the agent against the new proxy URL/token), clears the
  topology-push dedup cache so the document is re-sent, re-fetches vendors,
  and — if the credential store was unlocked before the crash — shows a
  non-blocking "Credential store locked" banner whose Unlock button reopens
  the existing `UnlockModal`. Status bar shows "backend restarting…" while
  down. Verified live: two consecutive kills of the sidecar python process
  each recovered within ~1s, with the key push and topology re-push landing
  on the new port.
- **Area:** Reliability, Electron–sidecar lifecycle.
- **Evidence:** When the sidecar exits, `sidecarProcess`/`sidecarReady` are reset (`app/electron/main.ts:86-93`), so a later `startSidecar()` spawns a fresh process with a **new port and token**. But: (1) the stored OpenRouter key is only pushed at app startup and on key change (`main.ts:679-681`, `main.ts:609-621`) — a respawned sidecar has no key, so chat 503s until app restart; (2) the renderer's `SidecarClient` is built once from `sidecar:info` and keeps the dead port/stale token; (3) the credential store is locked again with no UI indication.
- **Impact:** Any sidecar crash (or OS kill) puts the app in a confusing half-broken state: every device call and chat message fails with opaque errors.
- **Suggested fix:** In `child.on("exit")`, if the app is not quitting, respawn (with backoff), re-push the API key on announce, and broadcast a `sidecar:restarted` event with the new `{port, token}`; the renderer rebuilds its `SidecarClient`, re-pushes the current topology, and shows a "credential store locked — unlock again" banner.

### ONO3-03 Medium: Topology Save Is The Only Non-Atomic Persisted Write — RESOLVED

- **Status:** Resolved (2026-07-08). `writeDoc()` now uses the same tmp-file +
  `renameSync` pattern as the other persisted stores.
- **Area:** File safety.
- **Evidence:** `writeDoc()` writes the user's `.onops` with a plain `writeFileSync` (`app/electron/main.ts:31-34`), while chats, operations, and settings all use the tmp-file + `renameSync` pattern (`main.ts:257-262`, `main.ts:367-372`, `main.ts:508-513`).
- **Impact:** A crash or disk-full mid-save can corrupt the one file that is real user work — the least appropriate place for the least-safe write.
- **Suggested fix:** Use the same tmp + rename pattern in `writeDoc()`.

### ONO3-04 Medium: Agent `remove_items` / `update_node` Break "One Tool Call = One Undo Step" — RESOLVED

- **Status:** Resolved (2026-07-05), together with ONO2-04. New store method
  `removeNodesAndLinks(nodeIds, linkIds)` removes nodes, incident links, and
  explicit links in one `recordHistory()`; `removeSelected()` now delegates to
  it. `remove_items` calls it instead of looping. `updateNetops` gained an
  opt-out (`{ recordHistory: false }`), and `update_node` now brackets rename
  + netops patch with a single `beginHistoryEntry()` — one undo step per tool
  call. Single-item `removeNode`/`removeLink` behavior is unchanged for
  direct canvas/Inspector use.
- **Area:** Agent UX, undo integrity.
- **Evidence:** `remove_items` loops `store.removeLink(id)` / `store.removeNode(id)` (`app/src/agent/tools.ts:506-507`), and each store method records its own history entry (`app/src/editor/topologyStore.ts:552`, `topologyStore.ts:607`) — deleting 3 nodes + 4 links takes 7 undo presses to revert. `update_node` with a rename plus a netops patch records 2 entries (`tools.ts:532-543`; `updateNetops` records history at `topologyStore.ts:497`). `addNodesAndLinks` already got this right by design (`topologyStore.ts:125-127`).
- **Impact:** Undoing an agent edit is unreliable in exactly the destructive cases where users reach for undo. This compounds ONO2-04: today undo is the only recovery from an unapproved agent deletion.
- **Suggested fix:** Add a batched `removeNodesAndLinks(nodeIds, linkIds)` store method (single `recordHistory()`), and make `update_node` group its rename + netops patch into one entry. When ONO2-04's approval lands, the approved change should apply as that single entry.

### ONO3-05 Low/Medium: `/creds/unlock` Accepts Arbitrary Renderer-Supplied Paths

- **Area:** Trust boundary, filesystem safety.
- **Evidence:** The renderer sends a free-text path (persisted in localStorage, editable in `app/src/credentials/UnlockModal.tsx:13`); the sidecar will read any file or, with `create_if_missing`, create directories and write a new store at any path the user account can reach (`backend/opennetops_backend/main.py:218-231`).
- **Impact:** After the earlier hardening removed renderer-controlled paths from topology save, this is the last renderer-controlled filesystem path crossing a trust boundary. A compromised renderer gets a (constrained) file-create primitive and an existence oracle via error messages. Low likelihood, but inconsistent with the rest of the design.
- **Suggested fix:** Let Electron main own the path: the existing `dialog:credPath` picker returns a main-validated path; main could pass a session-scoped path handle (or simply perform the unlock call itself) so the sidecar only ever receives paths a user picked in a native dialog.

### ONO3-06 Low: LLM Proxy Leaks The httpx Client And Returns Raw 500s On Upstream Failure — RESOLVED

- **Status:** Resolved (2026-07-08). `build_request`/`send` are wrapped in
  try/except `httpx.HTTPError`; on failure the client is closed and a 502 with
  a friendly detail is raised. New test asserts the 502, the message, and that
  `aclose()` ran.
- **Area:** Backend robustness, chat UX.
- **Evidence:** In `chat_completions`, the `httpx.AsyncClient` is created, then `client.send(...)` is awaited before any try/except (`backend/opennetops_backend/main.py:415-419`). If the connect fails (network down, DNS, OpenRouter outage), the exception escapes — the client is never closed and the renderer receives an unhandled 500 with a Python traceback string.
- **Suggested fix:** Wrap build/send in try/except; on failure `await client.aclose()` and raise a 502 with a friendly detail ("could not reach OpenRouter — check your connection"). Add a test with a `send` that raises.

### ONO3-07 Low: Device-Name Matching Is Case-Insensitive In Diagram Tools But Exact In The Executor — RESOLVED

- **Status:** Resolved (2026-07-08). `TopologyStore.get` now falls back to a
  case-insensitive match when the exact key misses — unambiguous matches only
  (the loader's duplicate check is exact-case, so `Edge1`/`edge1` can coexist;
  an ambiguous lookup raises `KeyError("ambiguous device name: …")`). Covers
  both the executor and `/test_connection`. Three new tests.
- **Area:** Agent reliability.
- **Evidence:** Diagram tools resolve names case-insensitively so LLM casing slips don't matter (`app/src/agent/tools.ts:183-189`), but `run_commands` passes names straight to the sidecar, where `TopologyStore.get` is exact-match (`backend/opennetops_backend/topology.py:274-278`).
- **Impact:** The same casing slip that succeeds for a diagram edit fails execution with "unknown device: r1" — inconsistent and confusing.
- **Suggested fix:** In `TopologyStore.get`, fall back to a case-insensitive match when the exact key misses (unambiguous matches only), or normalize names in the `run_commands` tool before dispatch.

### ONO3-08 Low: Persisted Stores Grow Unboundedly With Full-File Rewrites — RESOLVED

- **Status:** Resolved (2026-07-08). New pure helper
  `app/electron/pruneStore.ts` caps retention per topology (newest 200
  operations by `startedAt`, newest 50 chat sessions by `updatedAt`); applied
  in the `save`/`rebindPath`/`list` IPC handlers (list also writes back once
  to clean up legacy oversized files). Vitest added as the app's first test
  runner; 6 unit tests cover the prune helper (`npm run test`).
- **Area:** Long-term robustness.
- **Evidence:** `chats.json` and `operations.json` are each a single file rewritten in full on every save (`app/electron/main.ts:257-262`, `main.ts:367-372`). Chat sessions embed entire transcripts; operation records embed full device output for every command (`app/src/agent/operationHistoryStore.ts:147-163`). Nothing prunes or caps either store.
- **Impact:** Fine today; over months of real use every message/operation save rewrites megabytes, and hydration cost grows without bound.
- **Suggested fix:** Cap retained operations per topology (e.g. last 200, oldest evicted) and/or move to per-topology files so one project's history doesn't tax the others. Same idea for chats.

### ONO3-09 Low: Packaged-Build Blockers (Dev-Only Paths, `file://` CORS) — PARTIALLY RESOLVED

- **Status:** Blockers resolved (2026-07-08). `backendDir()` in
  `app/electron/main.ts` resolves the backend to
  `process.resourcesPath/backend` when `app.isPackaged` (repo layout in dev),
  with the packaged-layout contract documented there and in the README. The
  sidecar CORS regex now also allows the literal `null` and bare `file://`
  origins a packaged renderer sends (`backend/tests/test_cors.py`, 5 tests).
  Remaining (deferred until distribution is a goal): installer/electron-builder
  config and actually bundling the backend into `resources/backend`.
- **Area:** Packaging readiness (not a bug in dev).
- **Evidence:** `PROJECT_ROOT = resolve(__dirname, "../../..")` and python discovery via `backend/.venv` (`app/electron/main.ts:8`, `main.ts:39-48`) only work in the repo layout. Separately, a packaged renderer loads via `loadFile` (`main.ts:135`), and Chromium sends `Origin: null` for `file:` pages — the sidecar CORS regex `^(file://|https?://(localhost|127\.0\.0\.1)(:\d+)?)$` (`backend/opennetops_backend/main.py:201`) matches neither `null` nor real `file://` origins, so every sidecar call would fail preflight in a packaged build.
- **Suggested fix:** Defer until packaging is a goal, but track it: bundle or locate the backend properly, and decide the CORS story consciously (e.g. allow the literal `null` origin, or drop CORS reliance since the bearer token is the real gate).

### ONO3-10 Info: Minor Notes

- `getReasoningCatalog()` fetches the OpenRouter catalog with no timeout (`app/electron/main.ts:638`); a hung fetch stalls the models modal probe.
- On systems where `safeStorage` encryption is unavailable (e.g. Linux without a keyring), `readApiKey()` returns null silently (`main.ts:556-568`) — setting a key errors loudly (good) but a previously stored key silently "disappears" at next launch.
- The `File → credential path` picker defaults to `creds.enc` in the CWD (`main.ts:663-671`), which in dev is the repo root. `.gitignore`'s `*.enc` covers it, but a default under `userData` would be tidier.

## Recommended Next Priority Order

1. ~~Fix the chat-proxy test regression (ONO3-01).~~ Done during this audit (2026-07-04).
2. ~~Update the READMEs (ONO2-06), including the obsolete `.env` key instructions.~~ Done during this audit (2026-07-04).
3. ~~Executor timeouts + per-device serialization (ONO2-03), including the `/test_connection` probe; add tests.~~ Done after this audit (2026-07-05).
4. ~~Approval for destructive topology tools (ONO2-04) together with batched-undo store methods (ONO3-04) — they share the fix surface in `tools.ts` / `topologyStore.ts`.~~ Done after this audit (2026-07-05).
5. ~~Sidecar crash recovery: respawn + key re-push + renderer rebind (ONO3-02).~~ Done after this audit (2026-07-08).
6. ~~Atomic `.onops` writes (ONO3-03) — small, isolated, high value per line.~~ Done after this audit (2026-07-08).
7. ~~LLM proxy upstream error handling (ONO3-06) and root `pytest.ini` (ONO2-08).~~ Done after this audit (2026-07-08).
8. ~~Case-insensitive device lookup in the executor path (ONO3-07).~~ Done after this audit (2026-07-08).
9. ~~History store caps/pruning (ONO3-08).~~ Done after this audit (2026-07-08).
10. ~~Packaging items (ONO3-09) when distribution becomes a goal~~ — blockers done after this audit (2026-07-08); installer work still deferred. Richer config approval (review 1 priority 5) when it becomes testable.

## Changes Made By This Audit

- `backend/tests/test_chat_proxy.py` — rewritten for the in-app key flow (ONO3-01); adds env-ignored and set/clear tests. Backend: 44 passed.
- `README.md`, `app/README.md`, `backend/README.md` — rewritten to match the shipped app (ONO2-06).
- `docs/project-review-2.md` — ONO2-06 / Thread 5 marked resolved.
- `docs/project-review-3.md` + `docs/project-review-3.html` — this report.

No other application source code was changed.
