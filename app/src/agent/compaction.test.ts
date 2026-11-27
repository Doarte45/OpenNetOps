import { afterEach, describe, expect, it, vi } from "vitest";
import type { SidecarClient } from "../lib/sidecar";
import {
  compactConversation,
  contextUse,
  isSummaryMessage,
  needsCompaction,
  splitForCompaction,
  summaryText,
  type SummaryMessage,
} from "./compaction";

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
          choices: [{ message: { content: "## Goal\nFix OSPF on r1" } }],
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
    expect(summaryText(first as SummaryMessage)).toBe("## Goal\nFix OSPF on r1");
    expect((first as SummaryMessage).compaction.replaced).toBe(8);
    expect(rest).toEqual(messages.slice(8));
    // Two turns of 0.5 + 0.25 replaced, plus the summary call.
    expect(outcome.carried.cost).toBeCloseTo(1.501);
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.messages[1].content).toContain("[Tool result]:");
  });

  it("summarizes only the conversation when the transcript starts with the system message", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "summary" } }], usage: {} })),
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
});
