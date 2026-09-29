# Pi agent — unimplemented capabilities worth adding

Written after upgrading `@earendil-works/pi-agent-core` / `@earendil-works/pi-ai`
from **0.75.4 → 0.84.4**.

These are capabilities the libraries expose that the app does **not** currently
use. Each entry notes whether it is genuinely new in 0.84 or was available in
0.75.4 and simply unused, since that changes how much credit the upgrade gets.

Suggested order: **#3** is the smallest contained win, **#2** is a live bug
affecting output quality today, **#1 + #2** together are the highest value.

---

## 1. Context budget + compaction

**Why.** Chat sessions are persisted per topology and pruned at 50 sessions
(`app/electron/pruneStore.ts`), but nothing bounds a *single* conversation.
`run_commands` returns raw CLI text, and `show running-config` against a real
device is thousands of tokens per call. A long troubleshooting session will hit
the context window and start failing mid-turn, with no warning to the user.

**What pi gives us.** These primitives operate directly on `AgentMessage[]` and
carry no other coupling:

- `estimateContextTokens(agent.state.messages)` → `ContextUsageEstimate`, based
  on real provider usage where available
- `shouldCompact(tokens, contextWindow, DEFAULT_COMPACTION_SETTINGS)`
- `estimateTokens(message)`, `serializeConversation`

**Shape of the work.** A context meter in the chat header, plus a `/compact`
slash command — the command menu in `app/src/agent/chatCommands.ts` already has
the pattern for adding one.

**Caveat.** The full `compact()` / `prepareCompaction()` functions want pi's
`Entry[]` session format and a `Models` instance, neither of which this app has.
The summarize step would be ours to write — but `app/src/agent/titleGenerator.ts`
is already exactly that pattern (a one-shot sidecar call pinned to the cheap
default model), so it is a small amount of new code.

**Availability.** The compaction module existed in 0.75.4.
`generateSummaryWithUsage` and the exported settings types are new in 0.84.

---

## 2. Fix the hardcoded model limits

**Why.** `app/src/agent/models.ts:46-65` pins `contextWindow: 128_000` and
`maxTokens: 4_096` for **every** model via `MODEL_TEMPLATE`. That is wrong in
both directions — Claude Opus is 200k, Gemini is far larger — and any
context-budget feature (#1) reads this number.

The `maxTokens: 4096` is the sharper edge. On OpenAI-compatible endpoints
reasoning tokens and the answer share that budget, so with reasoning set to
`high` on a long device-output summary the model can burn most of 4096 on
reasoning and emit a truncated answer. **This affects output quality today.**

0.84 added machinery for exactly this — `Agent.thinkingBudgets` plus internal
answer-room clamping — which the app cannot benefit from while the budget is a
fixed 4096.

**Shape of the work.** `window.api.models.supportsReasoning(id)` already does a
catalog lookup in the main process (`app/electron/main.ts`); extend it to return
context window and max output tokens alongside the reasoning flag, and thread
those into `buildModel()`.

**Availability.** The `contextWindow` / `maxTokens` fields are not new; the
`thinkingBudgets` answer-room clamping is new in 0.84.

---

## 3. Enforce approval rejection mechanically instead of by prose

**Why.** Every rejection path currently *throws* — `app/src/agent/tools.ts:346`,
`:473`, `:617`, `:695` — which pi turns into an error tool result. The
`SYSTEM_PROMPT` in `app/src/agent/agent.ts` then spends a paragraph asking the
model to "acknowledge briefly and stop. Do not retry or argue." That is a soft
guarantee: a model can and sometimes will retry.

**What pi gives us.** `AgentToolResult.terminate: true` ends the run after the
tool batch, deterministically. Returning a rejection *result* carrying
`terminate` instead of throwing would let us delete that prompt paragraph and
stop relying on instruction-following for a safety-adjacent behaviour.

**Availability.** `terminate` on a tool result existed in 0.75.4. **New in
0.84:** `terminate` also works on `beforeToolCall` blocks, and
`shouldStopAfterTurn` provides a turn-level version of the same control.

---

## 4. Cost and token display

**Why.** Every assistant message carries `usage` with a computed `cost.total`,
and pi exports `calculateCost()`. Nothing under `app/src/agent/` reads either.
The app already treats cost as a first-class concern — the model picker lists
expensive models, and auto-titling is pinned to the cheap default model
specifically to avoid inflating spend — so surfacing it fits the existing design.

**Shape of the work.** Accumulate per-session spend in
`app/src/agent/chatSessionStore.ts`, which already persists per-session state,
and render it in the chat header or session list.

**Availability.** Available in 0.75.4, unused.

---

## 5. Let the user type while the agent is running

**Why.** `app/src/agent/ChatPanel.tsx:555` disables the composer whenever
`running` is true; the only escape is Stop. During a long `show running-config`
sweep the user can only wait.

**What pi gives us.** `agent.steer()` injects a message after the current turn;
`agent.followUp()` runs one once the agent would otherwise stop. `steeringMode`
and `followUpMode` control how each queue drains, and
`clearSteeringQueue()` / `clearFollowUpQueue()` / `hasQueuedMessages()` round out
the API.

**Shape of the work.** `agent.abort()` is already wired to the Stop button
(`ChatPanel.tsx:347`), so the plumbing is familiar — keep the composer enabled
while running and route submissions to `steer()` instead of `prompt()`.

**Availability.** Available in 0.75.4, unused.

---

## Deliberately not recommended

- **`harness/tools/*`** (new in 0.84 — bash, read, edit, write tools). These are
  coding-agent tools that run local shell commands and file edits. This app
  routes device work through structured `run_commands` batches by design; these
  cut against that.
- **`search/*`** (new in 0.84). Transcript search would suit `ChatSessionList`,
  but it is built on pi's own session/JSONL repo format. We have our own store
  in `chatSessionStore.ts` + `pruneStore.ts`; adopting pi's would be a large
  migration for a search box.
- **`createModels()` / models-store** (new in 0.84). A live provider catalog with
  credential storage and OAuth login flows. It duplicates what the sidecar proxy
  already does on purpose, and its auth model assumes the client holds provider
  keys — exactly what this app avoids.
- **Telemetry spans** (new in 0.84). Real, but aimed at server-side
  observability; heavy for a desktop app.
