import {
  DEFAULT_COMPACTION_SETTINGS,
  estimateContextTokens,
  estimateTokens,
  serializeConversation,
  shouldCompact,
} from "./contextEstimate";
import type { SidecarClient } from "../lib/sidecar";
import { addUsage, sessionUsage, type SessionUsage } from "./sessionUsage";
import { sidecarComplete } from "./sidecarComplete";
import { conversationOf } from "./transcript";

/** How full the model's context window is. */
export interface ContextUse {
  /** Estimated tokens the next request would send. pi takes the last reply's
   *  reported usage and estimates only what came after it. */
  tokens: number;
  window: number;
  /** tokens / window, 0–1+. */
  fraction: number;
}

export function contextUse(messages: unknown[], contextWindow: number): ContextUse {
  const tokens = estimateContextTokens(withoutStaleUsage(messages)).tokens;
  return { tokens, window: contextWindow, fraction: contextWindow > 0 ? tokens / contextWindow : 0 };
}

/** Replies kept verbatim through a compaction still report the usage of the
 *  larger context they were sent with. Drop those so pi estimates from the
 *  text until a reply made after the compaction reports real numbers. */
function withoutStaleUsage(messages: unknown[]): unknown[] {
  const summary = [...messages].reverse().find(isSummaryMessage);
  if (!summary) return messages;
  return messages.map((m) => {
    const msg = m as { role?: unknown; timestamp?: unknown };
    if (msg.role !== "assistant" || !(typeof msg.timestamp === "number")) return m;
    if (msg.timestamp > summary.timestamp) return m;
    const { usage: _stale, ...rest } = m as { usage?: unknown };
    return rest;
  });
}

/** Headroom kept free for the next reply. pi's default (16k) would be half
 *  of a 32k window, so small windows reserve a quarter instead. */
function reserveTokens(contextWindow: number): number {
  return Math.min(DEFAULT_COMPACTION_SETTINGS.reserveTokens, Math.floor(contextWindow / 4));
}

/** True once the conversation is close enough to the window that the next
 *  turn risks failing. */
export function needsCompaction(use: ContextUse): boolean {
  return shouldCompact(use.tokens, use.window, {
    ...DEFAULT_COMPACTION_SETTINGS,
    reserveTokens: reserveTokens(use.window),
  });
}

/** Share of the window at which the header meter turns to a warning. */
export const CONTEXT_WARN_FRACTION = 0.75;

/** Marks the user message that stands in for compacted history. */
export interface CompactionInfo {
  /** Messages the summary replaced. */
  replaced: number;
  /** Estimated context tokens before compaction. */
  tokensBefore: number;
}

export interface SummaryMessage {
  role: "user";
  content: [{ type: "text"; text: string }];
  timestamp: number;
  compaction: CompactionInfo;
}

export function isSummaryMessage(m: unknown): m is SummaryMessage {
  return (
    !!m &&
    typeof m === "object" &&
    (m as { role?: unknown }).role === "user" &&
    !!(m as { compaction?: unknown }).compaction
  );
}

/** Wording the model sees ahead of the summary. */
const SUMMARY_PREFIX =
  "[The earlier part of this conversation was summarized to save context. " +
  "Summary follows.]\n\n";

/** Text of a summary message without the prefix the model sees. */
export function summaryText(m: SummaryMessage): string {
  const text = m.content[0]?.text ?? "";
  return text.startsWith(SUMMARY_PREFIX) ? text.slice(SUMMARY_PREFIX.length) : text;
}

function isUserTurnStart(m: unknown): boolean {
  return (
    !!m && typeof m === "object" && (m as { role?: unknown }).role === "user" && !isSummaryMessage(m)
  );
}

/** Split a transcript into the older part to summarize and the recent part
 *  to keep verbatim. The cut always lands on a user message, so a tool call
 *  is never separated from its result. Recent keeps whole turns from the end
 *  while they fit in `keepRecentTokens`, but always at least the last turn.
 *  Null when there's nothing older than the last turn to summarize (or only
 *  a previous summary). */
export function splitForCompaction(
  messages: unknown[],
  keepRecentTokens: number = DEFAULT_COMPACTION_SETTINGS.keepRecentTokens,
): { older: unknown[]; recent: unknown[] } | null {
  let cut = -1;
  let kept = 0;
  for (let i = messages.length - 1; i > 0; i--) {
    kept += estimateTokens(messages[i]);
    if (!isUserTurnStart(messages[i])) continue;
    if (cut !== -1 && kept > keepRecentTokens) break;
    cut = i;
  }
  if (cut <= 0) return null;
  // Only an earlier summary before the last turn: nothing new to fold in.
  if (messages.slice(0, cut).every(isSummaryMessage)) return null;
  return { older: messages.slice(0, cut), recent: messages.slice(cut) };
}

/** The model that writes summaries, pinned to an exact id and kept apart
 *  from DEFAULT_MODEL_ID (the chat default and title model). Summaries used
 *  to run on DEFAULT_MODEL_ID, the `~openai/gpt-mini-latest` alias, which
 *  went stale (still openai/gpt-5.4-mini): sent 230k+ characters, that model
 *  billed 8 prompt tokens, ignored the input and answered "Yes — I'm ready",
 *  and the fake summary replaced the real history. An exact id can't drift
 *  to a different model underneath us. GPT-6 Luna: 1.05M context (922k
 *  prompt cap on some routes), 128k max output. */
export const SUMMARY_MODEL = "openai/gpt-6-luna";
/** GPT-6 Luna reasons by default, and reasoning tokens count against
 *  max_tokens. Summarizing is extraction, not problem solving, so reasoning
 *  is turned off: cheaper, faster, and the whole SUMMARY_MAX_TOKENS budget
 *  goes to the summary itself. */
export const SUMMARY_REASONING = { effort: "none" } as const;
const SUMMARY_MAX_TOKENS = 8_000;
/** Cap on the transcript sent for summarizing (~100k tokens); pi's serializer
 *  already trims each tool result to 2000 characters. When longer, the
 *  oldest part is dropped — a previous summary, if any, is kept regardless.
 *  Provisional: openai/gpt-5.4-mini silently dropped prompts of 230k+
 *  characters (see SUMMARY_MODEL); 400k is still to be measured against
 *  GPT-6 Luna with a real key, and may change after that.
 *  summaryInputDropped() catches a dropped prompt either way. */
const MAX_TRANSCRIPT_CHARS = 400_000;

/** Rough characters per token, for checking the provider read the prompt. */
const CHARS_PER_TOKEN = 4;
/** Below this many expected prompt tokens the check is skipped: small
 *  requests vary too much in tokenization (and overhead) to judge. */
const MIN_EXPECTED_PROMPT_TOKENS = 4_000;
/** A prompt counts as dropped when the provider billed under this share of
 *  the expected tokens. Conservative: real tokenizers land within ~2x of the
 *  estimate, a dropped prompt is off by ~1000x. */
const MIN_PROMPT_TOKEN_RATIO = 0.1;

/** True when the provider reports far fewer prompt tokens than were sent,
 *  i.e. it silently ignored the input (seen with openai/gpt-5.4-mini: 8
 *  prompt tokens billed for a 230k-character request, HTTP 200). A
 *  `reported` of null means no usage came back; that is accepted, since
 *  there's nothing to judge by (the format check still applies). */
export function summaryInputDropped(sentChars: number, reported: number | null): boolean {
  if (reported === null) return false;
  const expected = sentChars / CHARS_PER_TOKEN;
  if (expected < MIN_EXPECTED_PROMPT_TOKENS) return false;
  return reported < expected * MIN_PROMPT_TOKEN_RATIO;
}

/** The headings INSTRUCTIONS asks for, matched loosely (case, spacing,
 *  heading level, a trailing colon). */
const SUMMARY_HEADINGS = [
  /^goal$/,
  /^findings$/,
  /^changes$/,
  /^open questions ?\/ ?next steps$/,
  /^key details$/,
];
const MIN_SUMMARY_HEADINGS = 2;

/** True when the reply looks like the summary that was asked for: at least
 *  MIN_SUMMARY_HEADINGS of the requested headings. A model that ignored its
 *  input replies with something else entirely ("Yes — I'm ready."). */
export function looksLikeSummary(text: string): boolean {
  const found = new Set<number>();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*#{1,6}\s*(.+?)\s*:?\s*$/);
    if (!m) continue;
    const title = m[1].replace(/\*\*/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    SUMMARY_HEADINGS.forEach((re, i) => {
      if (re.test(title)) found.add(i);
    });
  }
  return found.size >= MIN_SUMMARY_HEADINGS;
}

const SYSTEM_PROMPT = `You summarize a conversation between a network engineer and an AI assistant that inspects and configures network devices through tools. Another assistant will continue the conversation from your summary alone.

Do NOT continue the conversation or answer questions in it. ONLY output the summary.`;

const INSTRUCTIONS = `Summarize the conversation above as a checkpoint. Use this format:

## Goal
[What the user is trying to accomplish]

## Findings
- [What device output showed: states, errors, counters, routes — with device and interface names]

## Changes
- [Config applied to which device, topology edits, and any changes the user rejected]
- [Or "(none)"]

## Open questions / next steps
1. [What was about to happen or still needs doing]

## Key details
- [Exact device names, interface names, IP addresses, VLANs, commands and error messages needed to continue]

Be concise, but keep exact identifiers verbatim.`;

function transcriptFor(older: unknown[]): string {
  const previous = older.filter(isSummaryMessage).map(summaryText);
  const rest = older.filter((m) => !isSummaryMessage(m));
  let text = serializeConversation(rest);
  if (text.length > MAX_TRANSCRIPT_CHARS) {
    text = `[... earliest part omitted ...]\n\n${text.slice(-MAX_TRANSCRIPT_CHARS)}`;
  }
  const prior = previous.length
    ? `<previous-summary>\n${previous.join("\n\n")}\n</previous-summary>\n\n` +
      "Fold the previous summary into the new one.\n\n"
    : "";
  return `<conversation>\n${text}\n</conversation>\n\n${prior}${INSTRUCTIONS}`;
}

export interface CompactionResult {
  ok: true;
  messages: unknown[];
  /** Usage of the replaced messages plus the summary call, to add to the
   *  session's carried totals. */
  carried: SessionUsage;
}

export type CompactionOutcome =
  | CompactionResult
  /** Nothing older than the last turn (see splitForCompaction). */
  | { ok: false; reason: "nothing-to-compact" }
  /** The summary call failed or was aborted, or its reply was rejected
   *  (the provider dropped the prompt, or the reply isn't a summary). */
  | { ok: false; reason: "failed" };

/** Replace everything but the most recent turns with an LLM-written summary.
 *  `transcript` may be the agent's whole transcript; system messages (the
 *  prompt) are left out of the split and of the result, which is the new
 *  conversation only (see transcript.ts). */
export async function compactConversation(
  sidecar: SidecarClient,
  transcript: unknown[],
  contextWindow: number,
  signal?: AbortSignal,
): Promise<CompactionOutcome> {
  // Keep less than the default when the window itself is small.
  const keep = Math.min(DEFAULT_COMPACTION_SETTINGS.keepRecentTokens, Math.floor(contextWindow / 4));
  const messages = conversationOf(transcript);
  const split = splitForCompaction(messages, keep);
  if (!split) return { ok: false, reason: "nothing-to-compact" };
  const user = transcriptFor(split.older);
  const result = await sidecarComplete(
    sidecar,
    {
      model: SUMMARY_MODEL,
      system: SYSTEM_PROMPT,
      user,
      maxTokens: SUMMARY_MAX_TOKENS,
      reasoning: SUMMARY_REASONING,
    },
    "compaction",
    signal,
  );
  if (!result) return { ok: false, reason: "failed" };
  // A bad summary must not replace the real history: fail instead, and the
  // chat keeps the transcript as it was.
  const sentChars = SYSTEM_PROMPT.length + user.length;
  if (summaryInputDropped(sentChars, result.reportedPromptTokens)) {
    console.warn(
      `[compaction] provider ignored the input: ${result.reportedPromptTokens} prompt tokens reported, ` +
        `~${Math.round(sentChars / CHARS_PER_TOKEN)} expected`,
    );
    return { ok: false, reason: "failed" };
  }
  if (!looksLikeSummary(result.text)) {
    console.warn("[compaction] reply isn't in the summary format:", result.text.slice(0, 200));
    return { ok: false, reason: "failed" };
  }
  const summary: SummaryMessage = {
    role: "user",
    content: [{ type: "text", text: SUMMARY_PREFIX + result.text }],
    timestamp: Date.now(),
    compaction: {
      replaced: split.older.length,
      tokensBefore: contextUse(messages, contextWindow).tokens,
    },
  };
  return {
    ok: true,
    messages: [summary, ...split.recent],
    carried: addUsage(sessionUsage(split.older), result.usage),
  };
}
