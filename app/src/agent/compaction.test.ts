import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidecarClient } from "../lib/sidecar";
import {
  compactConversation,
  contextUse,
  isSummaryMessage,
  looksLikeSummary,
  needsCompaction,
  splitForCompaction,
  summaryInputDropped,
  summaryText,
  SUMMARY_MODEL,
  type SummaryMessage,
} from "./compaction";

const GOOD_SUMMARY = "## Goal\nFix OSPF on r1\n\n## Findings\n- r1 Gi0/1 down";

const text = (chars: number) => "x".repeat(chars);
const user = (chars = 40, timestamp = 1) => ({
  role: "user",
  content: [{ type: "text", text: text(chars) }],
  timestamp,
});
const toolCall = (timestamp = 1, totalTokens = 0) => ({
  role: "assistant",
  content: [{ type: "toolCall", id: "t", name: "run_commands", arguments: {} }],
  stopReason: "toolUse",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, cost: { total: 0.5 } },
  timestamp,
});
const toolResult = (chars = 40) => ({
  role: "toolResult",
  toolCallId: "t",
  toolName: "run_commands",
  content: [{ type: "text", text: text(chars) }],
});
const answer = (chars = 40, timestamp = 1, totalTokens = 0) => ({
  role: "assistant",
  content: [{ type: "text", text: text(chars) }],
  stopReason: "stop",
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, cost: { total: 0.25 } },
  timestamp,
});
const turn = (resultChars = 40) => [user(), toolCall(), toolResult(resultChars), answer()];
/** The leading system message pi 1.x keeps in the agent's transcript. */
const system = { role: "system", content: text(40_000), timestamp: 0 };

describe("splitForCompaction", () => {
  it("keeps whole turns from the end, cutting on a user message", () => {
    // Each turn is ~ (40 + 40 + big result + 40) / 4 tokens.
    const messages = [...turn(4000), ...turn(4000), ...turn(4000)];
    const split = splitForCompaction(messages, 2500)!;
    expect(split.recent).toHaveLength(8);
    expect(split.older).toHaveLength(4);
    expect(split.recent[0]).toMatchObject({ role: "user" });
  });

  it("always keeps the last turn, even when it alone is over budget", () => {
    const messages = [...turn(), ...turn(40_000)];
    const split = splitForCompaction(messages, 100)!;
    expect(split.recent).toHaveLength(4);
    expect(split.older).toHaveLength(4);
  });

  it("has nothing to do with a single turn or only a prior summary before it", () => {
    expect(splitForCompaction(turn(40_000), 10)).toBeNull();
    const summary = { ...user(), compaction: { replaced: 4, tokensBefore: 1 } };
    expect(splitForCompaction([summary, ...turn(40_000)], 10)).toBeNull();
  });
});

describe("contextUse / needsCompaction", () => {
  it("uses the last reply's reported usage plus an estimate of what follows", () => {
    const use = contextUse([user(), answer(40, 1, 90_000), user(400)], 128_000);
    expect(use.tokens).toBe(90_000 + 100);
    expect(needsCompaction(use)).toBe(false);
    expect(needsCompaction(contextUse([user(), answer(40, 1, 120_000)], 128_000))).toBe(true);
  });

  it("ignores usage reported before a compaction", () => {
    const summary = { ...user(400, 5), compaction: { replaced: 10, tokensBefore: 120_000 } };
    const stale = contextUse([summary, user(40, 2), answer(40, 3, 120_000)], 128_000);
    expect(stale.tokens).toBe(120);
    const fresh = contextUse([summary, user(40, 2), answer(40, 3, 120_000), user(40, 6), answer(40, 7, 900)], 128_000);
    expect(fresh.tokens).toBe(900);
  });

  it("leaves the agent's system message out of the estimate, as before", () => {
    const withPrompt = contextUse([system, user(400)], 128_000);
    expect(withPrompt.tokens).toBe(contextUse([user(400)], 128_000).tokens);
    expect(withPrompt.tokens).toBe(100);
  });
});

describe("compactConversation", () => {
  afterEach(() => vi.unstubAllGlobals());
  const sidecar = { chatBaseUrl: "http://sidecar/v1", authToken: "t" } as SidecarClient;

  it("replaces older turns with a summary and carries their usage", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: GOOD_SUMMARY } }],
          usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.001 },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const messages = [...turn(4000), ...turn(4000), ...turn(40)];
    const outcome = await compactConversation(sidecar, messages, 4_000);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const [first, ...rest] = outcome.messages;
    expect(isSummaryMessage(first)).toBe(true);
    expect(summaryText(first as SummaryMessage)).toBe(GOOD_SUMMARY);
    expect((first as SummaryMessage).compaction.replaced).toBe(8);
    expect(rest).toEqual(messages.slice(8));
    // Two turns of 0.5 + 0.25 replaced, plus the summary call.
    expect(outcome.carried.cost).toBeCloseTo(1.501);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[1].content).toContain("[Tool result]:");
    expect(body.model).toBe("openai/gpt-6-luna");
    expect(SUMMARY_MODEL).toBe("openai/gpt-6-luna");
    expect(body.reasoning).toEqual({ effort: "none" });
    expect(body.max_tokens).toBe(8_000);
  });

  it("summarizes only the conversation when the transcript starts with the system message", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: GOOD_SUMMARY } }], usage: {} })),
    );
    vi.stubGlobal("fetch", fetchMock);
    // Only the prompt precedes the last turn: nothing to summarize.
    expect(await compactConversation(sidecar, [system, ...turn(40_000)], 4_000)).toEqual({
      ok: false,
      reason: "nothing-to-compact",
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const messages = [...turn(4000), ...turn(4000), ...turn(40)];
    const outcome = await compactConversation(sidecar, [system, ...messages], 4_000);
    if (!outcome.ok) throw new Error("expected a compaction");
    // The result is conversation only; ChatPanel puts the agent's system
    // message back in front (withSystemOf).
    expect(outcome.messages.some((m) => (m as { role: string }).role === "system")).toBe(false);
    expect(outcome.messages.slice(1)).toEqual(messages.slice(8));
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[1].content).not.toContain(system.content);
  });

  it("reports a failed summary call", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 502 })));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const outcome = await compactConversation(sidecar, [...turn(), ...turn()], 128_000);
    expect(outcome).toEqual({ ok: false, reason: "failed" });
  });

  /** A conversation big enough (~25k tokens) for the prompt-token check. */
  const big = () => [...turn(2000), ...turn(2000), ...turn(2000), ...Array.from({ length: 50 }, () => turn(1900)).flat(), ...turn(40)];
  const reply = (content: string, usage: unknown) =>
    vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }], usage })));

  it("fails, leaving the history alone, when the provider billed 8 prompt tokens", async () => {
    vi.stubGlobal("fetch", reply(GOOD_SUMMARY, { prompt_tokens: 8, completion_tokens: 12 }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const outcome = await compactConversation(sidecar, big(), 128_000);
    expect(outcome).toEqual({ ok: false, reason: "failed" });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/8 prompt tokens reported, ~\d+ expected/));
  });

  it("fails when the reply isn't in the summary format", async () => {
    vi.stubGlobal("fetch", reply("Yes — I'm ready. Ask me anything.", { prompt_tokens: 30_000 }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await compactConversation(sidecar, big(), 128_000)).toEqual({ ok: false, reason: "failed" });
  });

  it("compacts a big conversation when the prompt was read", async () => {
    vi.stubGlobal("fetch", reply(GOOD_SUMMARY, { prompt_tokens: 30_000, completion_tokens: 200 }));
    const outcome = await compactConversation(sidecar, big(), 128_000);
    expect(outcome.ok).toBe(true);
  });
});

describe("summaryInputDropped", () => {
  it("flags a dropped prompt", () => {
    expect(summaryInputDropped(230_000, 8)).toBe(true);
  });
  it("accepts a normal count, even well under the estimate", () => {
    expect(summaryInputDropped(150_000, 56_659)).toBe(false);
    expect(summaryInputDropped(100_000, 10_000)).toBe(false);
  });
  it("accepts a reply that reported no usage", () => {
    expect(summaryInputDropped(300_000, null)).toBe(false);
  });
  it("skips small requests below the threshold", () => {
    expect(summaryInputDropped(8_000, 1)).toBe(false);
    expect(summaryInputDropped(15_000, 0)).toBe(false);
    expect(summaryInputDropped(20_000, 0)).toBe(true);
  });
});

describe("looksLikeSummary", () => {
  it("accepts the requested format", () => {
    expect(looksLikeSummary(GOOD_SUMMARY)).toBe(true);
    expect(
      looksLikeSummary("## Goal\nx\n## Findings\n- y\n## Changes\n(none)\n## Open questions / next steps\n1. z\n## Key details\n- r1"),
    ).toBe(true);
  });
  it("is lenient about case, spacing, level and colons", () => {
    expect(looksLikeSummary("  ##goal\nx\n###  OPEN QUESTIONS/NEXT   STEPS :\n1. z")).toBe(true);
    expect(looksLikeSummary("# **Key Details**\n- a\n#### changes:\n- b")).toBe(true);
  });
  it("rejects replies that aren't summaries", () => {
    expect(looksLikeSummary("Yes — I'm ready. Ask me anything.")).toBe(false);
    expect(looksLikeSummary("Use scissors carefully.\n\n```py\ndef bfs(g):\n  pass\n```")).toBe(false);
    // One heading is not enough, nor are headings named only in the text.
    expect(looksLikeSummary("## Goal\nThe goal and findings and changes.")).toBe(false);
  });
});
