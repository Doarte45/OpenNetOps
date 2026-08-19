# OpenNetOps V2 Project Review 4

## Executive Summary

This fourth audit (2026-07-09) verified every remediation claimed by the
first three reviews against the current code, then swept the parts of the
app no prior review had ever read: the ~6,000-line renderer UI layer
(`App.tsx`, `Canvas.tsx`, `ChatPanel.tsx`, `Inspector.tsx`, the credential
and model modals, the full `preload.ts` IPC surface) and the three features
that landed after review 3 was written — sidecar crash recovery, persisted
store pruning, and the topology approval union.

The verdict on prior work is very good: **every "Resolved" claim from
reviews 1–3 checks out in the current code**, and all three suites are
green (typecheck, vitest 6/6, pytest 59/59). The crash-recovery, pruning,
and approval-union code is well-designed and matches its documentation.
The credential UI never echoes secrets, the crypto in `creds.py` is solid
(PBKDF2-HMAC-SHA256 at 600k iterations + Fernet, atomic writes), and the
Electron trust boundary remains tight — no IPC handler beyond the known
ONO3-05 case accepts a renderer-supplied filesystem path.

The most significant new findings are all in the renderer's session/agent
plumbing, which no review had read before:

- **ONO4-01 (High):** switching chats while a debounced transcript write is
  pending copies the *previous* chat's messages into the *newly opened*
  chat and persists the corruption to disk.
- **ONO4-02 (Medium):** a pending approval bubble is abandoned (never
  resolved) on chat switch, leaving a dangling tool call in the persisted
  transcript; it is also not cleared on sidecar restart, where Approve
  would fire against the dead sidecar.
- **ONO4-03 (Medium):** canvas quick actions splice synthetic messages into
  the agent transcript with no guard against an in-flight streaming turn.
- **ONO4-04 (Medium, UX):** `File → Open` and closing the window silently
  discard unsaved topology changes; only `File → New` asks.

Everything else is low severity or housekeeping — including one item worth
doing today: the repo root still contains a **`.env` file with a live
OpenRouter key that the app no longer reads** (the key moved in-app in
`d06d0f9`). It has never been committed (verified against full git
history), but it is a stale plaintext secret sitting in the working tree.

## Verification Performed

```text
cd app
npm run typecheck
Result: passed

cd app
npm test          (vitest)
Result: 6 passed (electron/pruneStore.test.ts)

pytest            (from repo root; root pytest.ini -> backend/tests)
Result: 59 passed in 18.29s
```

Static audit reads covered: all of `app/electron/` (`main.ts`, `preload.ts`,
`pruneStore.ts`), the full agent layer (`tools.ts`, `agent.ts`, `quickActions.ts`,
`chatSessionStore.ts`, `operationHistoryStore.ts`, `titleGenerator.ts`,
`models.ts`, `modelStore.ts`, `chatCommands.ts`, `ChatPanel.tsx`,
`ApprovalModal.tsx`, `ChatSessionList.tsx`, `ModelManagerModal.tsx`),
the editor layer (`topologyStore.ts`, `Canvas.tsx`, `Inspector.tsx`,
`CanvasToolbar.tsx`, `OperationHistoryPanel.tsx`, `readiness.ts`,
`shortcuts.ts`), the credentials UI (`UnlockModal.tsx`,
`CredentialManagerModal.tsx`), `lib/sidecar.ts`, `App.tsx`, and the backend
delta (`main.py`, `creds.py`, plus targeted re-checks of `executor.py` and
`topology.py`).

## Prior Findings: Status Check

| Finding | Status |
| --- | --- |
| Review 1 priorities 1–4, 6–9 | Resolved (re-verified; still true) |
| Review 1 priority 5 — richer config approval + preflight | **Still deferred by user decision** (untestable without real devices); not re-opened |
| ONO2-01…ONO2-08 | All resolved (re-verified; typecheck passes, sandbox on at `app/electron/main.ts:229`, root `pytest.ini` collects 59 tests) |
| ONO3-01 — chat-proxy test | Resolved; `test_chat_proxy.py` 6 tests green |
| ONO3-02 — sidecar crash recovery | Resolved; respawn/backoff/give-up verified (`app/electron/main.ts:89-202`), renderer rebind verified (`app/src/App.tsx:538-566`) — see ONO4-09 for one residual gap |
| ONO3-03 — atomic `.onops` writes | Resolved; `writeDoc()` uses tmp + rename (`main.ts:47-52`) |
| ONO3-04 — batched agent undo | Resolved; `removeNodesAndLinks` single entry (`topologyStore.ts:645`), `update_node` brackets with `beginHistoryEntry()` (`tools.ts:617`) — but see ONO4-05 for the Inspector-side equivalent gap |
| ONO3-05 — `/creds/unlock` accepts renderer paths | **Still open.** Free-text path in `UnlockModal.tsx:51-56` (persisted in localStorage), sidecar reads/creates any path (`backend/opennetops_backend/main.py:221-234`) |
| ONO3-06 — LLM proxy upstream errors | Resolved; try/except + 502 + `aclose()` (`main.py:427-438`) |
| ONO3-07 — case-insensitive executor lookup | Resolved; unambiguous CI fallback (`topology.py:280-288`) |
| ONO3-08 — store caps/pruning | Resolved; `pruneStore.ts` + all save/list/rebind call sites; 6 vitest tests |
| ONO3-09 — packaging blockers | Blockers resolved (packaged `backendDir()`, CORS `null`/`file://`); installer/electron-builder work still deferred |
| ONO3-10 — info notes | **All three still present**: no-timeout OpenRouter catalog fetch (`main.ts:798`), silent `safeStorage` null on unsupported platforms (`main.ts:696`), cred-path picker defaults to `creds.enc` in CWD (`main.ts:827`) |

## New Findings

### ONO4-01 High: Fast Chat Switch Writes The Old Chat's Transcript Into The New Chat

- **Area:** Chat sessions, data integrity.
- **Evidence:** The transcript-mirroring effect in `app/src/App.tsx:391-511`
  debounces writes by 500 ms. Its cleanup deliberately flushes a pending
  write (`App.tsx:501-507`) — but `flush()` calls
  `updateActiveMessages(agent.state.messages)`, and
  `chatSessionStore.updateActiveMessages` targets whatever
  `get().activeSessionId` is *now* (`app/src/agent/chatSessionStore.ts:148-161`).
  When the user switches chats, `switchTo()` updates the store *before*
  React runs the old effect's cleanup, so the flush writes the **old
  agent's messages into the newly active session**, retitles it from the
  old chat's first user message, bumps `updatedAt`, and — via
  `persistActive()` — persists the corruption to `chats.json`. The
  agent-rebuild effect then seeds the new session's agent from the
  corrupted array.
- **Trigger window:** any agent event within 500 ms before the switch — e.g.
  switching chats right after a response finishes, which is exactly when
  users switch.
- **Impact:** The switched-to chat's real history is overwritten on disk
  (its messages are replaced wholesale, not appended to). This is the only
  data-corruption path found in this audit.
- **Suggested fix:** Make the write target explicit: change
  `updateActiveMessages(messages)` to `updateSessionMessages(sessionId,
  messages)` and pass the effect's captured `sessionId` (it already
  captures it for title generation). Alternatively, guard the cleanup
  flush: skip it when `useChatSessions.getState().activeSessionId !==
  sessionId`.

### ONO4-02 Medium: Pending Approvals Are Abandoned On Chat Switch And Survive Sidecar Restarts

- **Area:** Approval flow integrity.
- **Evidence:** On session switch, `App.tsx:329-332` clears the bubble with
  `setPendingApproval(null)` but never calls the stored `resolve` — the old
  agent's `run_commands` / topology tool call awaits that promise forever.
  The persisted transcript for that session now ends with an assistant
  `toolCall` that has **no matching `toolResult`**; switching back and
  prompting again sends that dangling pair upstream, which
  OpenAI-compatible providers reject. Separately, the
  `sidecar:restarted` handler (`App.tsx:540-556`) does not clear
  `pendingApproval` — the bubble stays up, and Approve resumes a tool
  closure holding the dead sidecar's client, so the "approved" batch fails
  with a connection error (config commands are *not* silently executed —
  the failure is safe but confusing).
- **Suggested fix:** In the session-switch effect, call
  `pending.resolve("reject")` before clearing (the tool then throws its
  normal rejection error, which also closes the turn with a valid
  toolResult). Add `setPendingApproval(null)` (with the same
  resolve-reject) to the `onSidecarRestarted` and `onSidecarFailed`
  handlers.

### ONO4-03 Medium: Quick Actions Can Corrupt An In-Flight Agent Turn

- **Area:** Agent transcript integrity.
- **Evidence:** `runQuickAction` splices synthetic `user` + `toolCall`
  messages into `agent.state.messages` by assignment
  (`app/src/agent/quickActions.ts:164-168`, `:212`), and the `onQuickAction`
  handler (`App.tsx:816-836`) never checks `agent.state.isStreaming` or a
  pending approval. Fired mid-turn, the synthetic entries interleave with
  the run loop's own writes — the loop may hold its own array reference, so
  entries can vanish or land out of order, and the model later sees a
  user/tool exchange spliced into the middle of its own turn.
- **Impact:** Occasional garbled or lost transcript entries; confusing
  context for subsequent prompts. Requires the user to right-click →
  quick-action while the agent is answering, so frequency is low.
- **Suggested fix:** Disable the quick-actions submenu (or no-op with a
  toast) while `agent.state.isStreaming` or an approval is pending.

### ONO4-04 Medium (UX): Open And Window Close Silently Discard Unsaved Changes

- **Area:** Data-loss guard rails.
- **Evidence:** `onNew()` asks "Discard unsaved changes?" (`App.tsx:620-626`),
  but `onOpen()` (`App.tsx:569-584`) loads the picked file over a dirty
  document with no prompt, and neither the renderer nor main installs any
  `close`/`before-quit` guard — closing the window with unsaved work loses
  it silently. `Ctrl+O` makes this a two-keystroke data loss.
- **Suggested fix:** Reuse the `onNew` dirty-check in `onOpen` (before the
  dialog). For window close, handle `close` in main: broadcast a
  "confirm quit" to the renderer or use a native `dialog.showMessageBox`
  when the renderer reports a dirty document (main can track dirty via a
  tiny IPC ping, or simply always confirm when `currentTopologyPath` has
  pending unsaved state reported by the renderer).

### ONO4-05 Low/Medium (UX): Inspector Field Edits Record One Undo Entry Per Keystroke

- **Area:** Undo integrity (the editor-side sibling of ONO3-04).
- **Evidence:** `updateNetops`, `updateShape`, and `updateLink` each call
  `recordHistory()` unconditionally (`app/src/editor/topologyStore.ts:504-505`,
  `:551-553`, `:605-607`), and the Inspector calls them on every `onChange`
  — typing `10.0.0.1` into Management IP creates 8 undo entries; editing
  tags, shape labels, dimensions, or interface names is the same. The undo
  stack (cap 100) floods, and every entry also clears redo. The Name field
  already does this right (commit on blur + one `beginHistoryEntry`,
  `Inspector.tsx:108-120`).
- **Suggested fix:** Apply the Name field's pattern to the other text
  inputs: local state, commit on blur/Enter with one history entry (the
  existing `{ recordHistory: false }` opt-out on `updateNetops` plus
  `beginHistoryEntry()` already provides the primitives).

### ONO4-06 Low: Renames Can Silently Create Duplicate Device Names

- **Area:** Topology consistency.
- **Evidence:** `add_nodes` and `generate_topology` reject duplicate names
  (`app/src/agent/tools.ts:404-409`, `:456-459`), but `update_node`'s rename
  (`tools.ts:617-621`) and the Inspector rename (`Inspector.tsx:108-120`)
  don't check collisions. The backend then flags `duplicate_name` as an
  error warning (only the first occurrence is indexed), and — since ONO3-07
  made executor lookup case-insensitive — a rename to `EDGE1` beside
  `edge1` makes both unexecutable ("ambiguous device name").
- **Suggested fix:** Reject colliding renames (case-insensitive) in both
  paths, mirroring `add_nodes`.

### ONO4-07 Low (UX): Chat Auto-Scrolls To Bottom On Every Render

- **Area:** Chat UX.
- **Evidence:** The scroll effect in `app/src/agent/ChatPanel.tsx:210-214`
  has no dependency array and no position check — every render (each
  streaming chunk, each status tick) yanks the transcript to the bottom, so
  the user cannot scroll up to re-read earlier output while the agent is
  responding.
- **Suggested fix:** Track whether the user is near the bottom (e.g.
  `scrollHeight - scrollTop - clientHeight < 40`) and only auto-scroll then,
  or only on message-count change.

### ONO4-08 Low: A Future Config-Mode Quick Action Would Bypass Approval

- **Area:** Latent approval-gate gap.
- **Evidence:** `QuickAction.mode` admits `"config"`
  (`app/src/agent/quickActions.ts:10`), and `runQuickAction` executes
  whatever it's given with `approval: "not_required"` and no
  `requestApproval` call (`quickActions.ts:180-203`). Every template today
  is `mode: "show"`, so nothing is exploitable now — but the first config
  template someone adds would silently push device config, bypassing the
  gate every other execution path enforces.
- **Suggested fix:** Assert `action.mode === "show"` in `runQuickAction`
  (throw otherwise), or narrow the type to `"show"` until an approval-aware
  config path exists.

### ONO4-09 Low: A Post-Announce Crash Loop Respawns Forever

- **Area:** Sidecar lifecycle (residual gap in the ONO3-02 fix).
- **Evidence:** The give-up counter only counts *never-announced* startups
  (`app/electron/main.ts:177-189`); a sidecar that announces and then dies
  (e.g. a native crash during the netmiko warm-up, or an environment that
  breaks a moment after bind) resets `startupFailures` on every announce
  and respawns forever at the 10 s backoff cap, with the renderer stuck on
  "backend restarting…" indefinitely.
- **Suggested fix:** Track announce-to-exit lifetime; if a sidecar dies
  within a few seconds of announcing N times in a row, treat it like a
  startup failure and surface `sidecar:failed`.

### ONO4-10 Info: Minor Notes

- **Stale secret:** `.env` at the repo root still holds a real
  `OPENROUTER_API_KEY` that nothing reads anymore (in-app keys since
  `d06d0f9`). It has never been committed (verified `git ls-files` + full
  history), but it should be deleted — and the key rotated if there's any
  doubt about where the file has traveled.
- After **Skip — fake devices only**, the status bar reads `0 cred(s)`
  (`App.tsx:635` keys off `unlocked`, not `credsUnlocked`); "no creds"
  would be honest.
- `MODEL_TEMPLATE.maxTokens` is a hard-coded `4_096` for every model
  (`app/src/agent/models.ts:52`) — long agent answers truncate mid-sentence
  on models that could go further.
- The file-shortcut `useEffect` in `App.tsx:640-658` has no dependency
  array, so it unsubscribes/resubscribes on every render. Harmless, but
  presumably unintended; `[]` plus refs (or keeping it as-is knowingly)
  would be tidier.
- `generateChatTitle` has no fetch timeout; a hung sidecar keeps the
  session's title-generation slot in `titleInFlightRef` forever (until app
  restart). Cosmetic.
- Renderer test coverage is still a single file (`pruneStore.test.ts`, 6
  tests) against ~8,000 renderer lines. The bugs in this review (ONO4-01,
  ONO4-02) live exactly in the untested session/agent plumbing — the
  chat-session store and the prune/rebind flows are pure enough to unit
  test cheaply with vitest.

## Recommended Next Priority Order

1. Fix the chat-switch transcript corruption (ONO4-01) — small fix, real
   data loss.
2. Resolve-reject pending approvals on chat switch and sidecar restart
   (ONO4-02) — shares the fix surface with #1 in `App.tsx`.
3. Guard quick actions during streaming (ONO4-03) and add dirty-checks to
   Open/close (ONO4-04).
4. Inspector undo granularity (ONO4-05) and duplicate-name rename guard
   (ONO4-06) — both small, both in existing files.
5. Main-owned credential path (ONO3-05, still open) — the last
   renderer-controlled filesystem path; pairs naturally with moving the
   `dialog:credPath` default out of the repo CWD (ONO3-10).
6. Low-severity polish as convenient: chat auto-scroll (ONO4-07), quick-action
   mode assert (ONO4-08), crash-loop give-up (ONO4-09), `.env` deletion and
   the other ONO4-10 notes.
7. Unchanged deferrals: richer config approval + preflight (review 1
   priority 5, still untestable) and installer/packaging (ONO3-09).

## Changes Made By This Audit

- `docs/project-review-4.md` + `docs/project-review-4.html` — this report.

No application source code was changed. All three test suites were run and
were green before and after (nothing in this audit modified them).
