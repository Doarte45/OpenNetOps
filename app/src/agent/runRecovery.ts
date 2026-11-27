/**
 * How a chat run ends, and the one retry after a context overflow.
 *
 * pi doesn't throw when the provider rejects a request: the run ends with an
 * assistant reply whose `stopReason` is "error" and whose `errorMessage` says
 * why. When that reason is "the request is too long for the model's context",
 * the chat compacts its older exchanges and continues the run once.
 */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";

/** An assistant reply that ended the run with a provider error. A user Stop
 *  ("aborted") isn't one. */
export function isErrorReply(m: unknown): m is AssistantMessage {
  return (
    !!m &&
    typeof m === "object" &&
    (m as { role?: unknown }).role === "assistant" &&
    (m as { stopReason?: unknown }).stopReason === "error"
  );
}

/** An error reply saying the request didn't fit the model's context. Only
 *  the error text is used: no context window is passed, so a reply that
 *  succeeded is never taken for an overflow. */
export function isOverflowReply(m: unknown): m is AssistantMessage {
  if (!isErrorReply(m) || typeof m.errorMessage !== "string") return false;
  // isContextOverflow reads usage only when given a context window.
  return isContextOverflow(m);
}

function textFromBody(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { error?: unknown; detail?: unknown; message?: unknown };
  if (typeof b.error === "string" && b.error.trim()) return b.error.trim();
  const nested = textFromBody(b.error);
  if (nested) return nested;
  if (typeof b.detail === "string" && b.detail.trim()) return b.detail.trim();
  if (typeof b.message === "string" && b.message.trim()) return b.message.trim();
  return null;
}

/** Readable text for an error reply. Provider errors often arrive as
 *  `<status> <JSON body>` (e.g. the sidecar's `503 {"detail": "..."}`); the
 *  message inside the body is shown instead of the raw JSON. */
export function describeRunError(m: { errorMessage?: unknown }): string {
  const raw = typeof m.errorMessage === "string" ? m.errorMessage.trim() : "";
  if (!raw) return "No details were given.";
  const match = raw.match(/^(?:(\d{3})\s*:?\s*)?(\{[\s\S]*\})$/);
  if (match) {
    try {
      const text = textFromBody(JSON.parse(match[2]));
      if (text) return match[1] ? `${text} (HTTP ${match[1]})` : text;
    } catch {
      // Not JSON after all; show it as it came.
    }
  }
  return raw;
}

/** What the chat shows under a reply that ended its run: a title and the
 *  reason, or null when there's nothing to say (success, or a user Stop). */
export function runErrorNotice(m: unknown): { title: string; text: string } | null {
  if (!isErrorReply(m)) return null;
  return {
    title: isOverflowReply(m)
      ? "The conversation is too long for this model."
      : "The model request failed.",
    text: describeRunError(m),
  };
}

/** What a compaction asked for by the recovery did. */
export type RecoveryCompaction =
  /** The transcript was replaced with a shorter one. */
  | "compacted"
  /** Nothing changed: nothing older than the latest exchange, or the summary
   *  call failed. */
  | "unchanged"
  /** Stop was pressed (or the chat switched away) during the compaction. */
  | "stopped";

export interface RunControl {
  /** The agent's transcript, system message(s) included. */
  messages(): readonly unknown[];
  /** Compact `transcript` (the current one without the failed reply) and,
   *  on success, make the result the agent's transcript. */
  compact(transcript: unknown[]): Promise<RecoveryCompaction>;
  /** agent.continue(). */
  continueRun(): Promise<void>;
  hasQueuedMessages(): boolean;
  /** True once the user pressed Stop for this send. */
  stopped(): boolean;
}

export type RunEnd =
  | { kind: "done" }
  | { kind: "stopped" }
  /** The run ended on an error reply that stays in the transcript. */
  | { kind: "error"; overflow: boolean };

/** Run `start` (agent.prompt), then keep the run going while it can: one
 *  compact-and-continue after a context overflow, and queued messages that a
 *  run ending early left waiting. */
export async function runWithOverflowRecovery(
  start: () => Promise<void>,
  ctl: RunControl,
): Promise<RunEnd> {
  await start();
  let retried = false;
  for (;;) {
    if (ctl.stopped()) return { kind: "stopped" };
    const transcript = ctl.messages();
    const last = transcript[transcript.length - 1];
    if (isOverflowReply(last)) {
      if (retried) return { kind: "error", overflow: true };
      retried = true;
      // The failed reply goes: the model never produced it, and continuing
      // needs the transcript to end on the user message or tool result.
      const outcome = await ctl.compact(transcript.slice(0, -1));
      if (outcome === "stopped" || ctl.stopped()) return { kind: "stopped" };
      if (outcome === "unchanged") return { kind: "error", overflow: true };
      await ctl.continueRun();
      continue;
    }
    // pi delivers queued messages after each step, but a run that ends early
    // (a rejected approval, a provider error) leaves them waiting.
    if (ctl.hasQueuedMessages()) {
      await ctl.continueRun();
      continue;
    }
    return isErrorReply(last) ? { kind: "error", overflow: false } : { kind: "done" };
  }
}
