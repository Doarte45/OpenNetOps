import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { TSchema } from "typebox";
import { loose } from "./looseMessage";
import { ClaudeAgent } from "./claudeAgent";
import { useHarnessErrors } from "./harnessErrorStore";
import { claudeBilledCost } from "./claudeStream";
import { rejectedResult, type TopologyView } from "./tools";

/** A stand-in for window.api.claude: records what the agent sends and lets
 *  the test play SDK frames back, shaped like the real CLI's output. */
function fakeClaudeApi() {
  const sent: Array<{ uuid: string; content: Array<{ type: string; text?: string }> }> = [];
  const toolResults: unknown[] = [];
  let onEvent: (key: string, m: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  const api = {
    start: vi.fn(async () => ({ resumed: false })),
    send: vi.fn(async (_key: string, uuid: string, content: never) => {
      sent.push({ uuid, content });
    }),
    interrupt: vi.fn(async () => {}),
    configure: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    toolResult: vi.fn(async (_key: string, _id: string, r: unknown) => {
      toolResults.push(r);
    }),
    complete: vi.fn(),
    onEvent: (cb: typeof onEvent) => ((onEvent = cb), () => {}),
    onToolCall: (cb: typeof onToolCall) => ((onToolCall = cb), () => {}),
    onClosed: () => () => {},
  };
  const frame = (m: unknown) => onEvent("chat-1", m);
  const stream = (event: unknown) => frame({ type: "stream_event", parent_tool_use_id: null, event });
  return {
    api,
    sent,
    toolResults,
    frame,
    stream,
    toolCall: (call: unknown) => onToolCall("chat-1", call),
    /** Claude Code's per-turn init frame; "none" = claude.ai plan login. */
    init(apiKeySource: string) {
      frame({ type: "system", subtype: "init", apiKeySource, session_id: "chat-1" });
    },
    /** One complete assistant message with a single tool_use block. */
    toolUseMessage(id: string, name: string, input: unknown) {
      stream({ type: "message_start", message: { id: `msg-${id}`, model: "claude-x", usage: { input_tokens: 10 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: `mcp__opennetops__${name}` } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
      stream({ type: "content_block_stop", index: 0 });
      stream({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } });
      stream({ type: "message_stop" });
    },
    textMessage(id: string, text: string) {
      stream({ type: "message_start", message: { id: `msg-${id}`, model: "claude-x", usage: { input_tokens: 20 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
      stream({ type: "content_block_stop", index: 0 });
      stream({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } });
      stream({ type: "message_stop" });
    },
    result(uuids: string[], cost: number) {
      frame({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "",
        user_message_uuids: uuids,
        total_cost_usd: cost,
        modelUsage: { "claude-x": { contextWindow: 1_000_000 } },
      });
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const topology: TopologyView = {
  devices: [{ name: "r1", vendor: "fake", mgmt_ip: "10.0.0.1", tags: [] }],
  links: [],
  selected_devices: ["r1"],
};

function user(text: string) {
  return { role: "user" as const, content: [{ type: "text" as const, text }], timestamp: Date.now() };
}

describe("ClaudeAgent", () => {
  let fake: ReturnType<typeof fakeClaudeApi>;
  let topo: TopologyView;
  const listDevices = {
    name: "list_devices",
    label: "List devices",
    description: "List devices",
    parameters: { type: "object", properties: {} },
    execute: vi.fn(async () => ({ content: [{ type: "text", text: "Devices: r1" }], details: null })),
  } as unknown as AgentTool<TSchema>;
  const removeItems = {
    name: "remove_items",
    label: "Remove",
    description: "Remove",
    parameters: { type: "object", properties: {} },
    execute: vi.fn(async () => rejectedResult("User rejected the topology change.")),
  } as unknown as AgentTool<TSchema>;

  function makeAgent() {
    return new ClaudeAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: [listDevices, removeItems],
      getTopology: () => topo,
      model: { id: "sonnet", name: "Sonnet", reasoning: true, vision: true },
      thinkingLevel: "off",
    });
  }

  beforeEach(() => {
    fake = fakeClaudeApi();
    topo = topology;
    (globalThis as { window?: unknown }).window = { api: { harness: "claude", claude: fake.api } };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("injects the topology, bridges tool calls and books cost", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("what's on r1?"));
    await flush();

    const first = fake.sent[0]!;
    expect(first.content[0]!.text).toContain("<topology>");
    expect(first.content[0]!.text).toContain("r1 (fake, 10.0.0.1)");
    expect(first.content[0]!.text).toContain("Selected on canvas: r1");
    expect(first.content.at(-1)!.text).toBe("what's on r1?");

    fake.init("ANTHROPIC_API_KEY");
    fake.toolUseMessage("t1", "list_devices", {});
    fake.toolCall({ callId: "c1", name: "list_devices", args: {} });
    await flush();
    expect(fake.toolResults).toEqual([{ content: [{ type: "text", text: "Devices: r1" }] }]);

    fake.textMessage("t2", "r1 is a fake router.");
    fake.result([first.uuid], 0.01);
    await done;

    const msgs = agent.state.messages.map(loose);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    // The display transcript keeps only what the user typed.
    expect(msgs[0].content).toEqual([{ type: "text", text: "what's on r1?" }]);
    expect(msgs[1].content[0]).toMatchObject({ type: "toolCall", id: "t1", name: "list_devices" });
    expect(msgs[2]).toMatchObject({ toolCallId: "t1", toolName: "list_devices", isError: false });
    expect(msgs[3].content[0].text).toBe("r1 is a fake router.");
    expect(msgs[3].usage.cost.total).toBeCloseTo(0.01);
    expect(agent.state.model.contextWindow).toBe(1_000_000);
    expect(agent.state.isStreaming).toBe(false);

    // Second turn: same canvas, so no topology block; cost is the delta of
    // the session's running total.
    const second = agent.prompt(user("thanks"));
    await flush();
    expect(fake.sent[1]!.content).toEqual([{ type: "text", text: "thanks" }]);
    fake.textMessage("t3", "Any time.");
    fake.result([fake.sent[1]!.uuid], 0.015);
    await second;
    expect(loose(agent.state.messages.at(-1)).usage.cost.total).toBeCloseTo(0.005);

    // The canvas changed: the topology goes along again.
    topo = { ...topology, selected_devices: [] };
    void agent.prompt(user("and now?"));
    await flush();
    expect(fake.sent[2]!.content[0]!.text).toContain("<topology>");
    expect(fake.sent[2]!.content[0]!.text).not.toContain("Selected on canvas");
  });

  it("records no spend when Claude Code is signed in with a Claude plan", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    fake.init("none");
    fake.textMessage("t1", "Hello.");
    fake.result([fake.sent[0]!.uuid], 0.02);
    await done;
    const reply = loose(agent.state.messages.at(-1));
    expect(reply.usage.cost.total).toBe(0);
    expect(reply.claudeBilled).toBeUndefined();
    expect(claudeBilledCost(agent.state.messages)).toBe(0);

    // Switched to an API key: only the new turn's share is booked, not the
    // plan turn already in Claude Code's running total.
    const second = agent.prompt(user("again"));
    await flush();
    fake.init("ANTHROPIC_API_KEY");
    fake.textMessage("t2", "Hi again.");
    fake.result([fake.sent[1]!.uuid], 0.03);
    await second;
    expect(loose(agent.state.messages.at(-1)).usage.cost.total).toBeCloseTo(0.01);
    expect(claudeBilledCost(agent.state.messages)).toBeCloseTo(0.01);
  });

  describe("spend across app restarts", () => {
    /** One prompt → reply → result; `total` is Claude Code's session total. */
    async function turn(agent: ClaudeAgent, keySource: string, total: number) {
      const done = agent.prompt(user("hi"));
      await flush();
      fake.init(keySource);
      fake.textMessage(`t${fake.sent.length}`, "Hello.");
      fake.result([fake.sent.at(-1)!.uuid], total);
      await done;
      return loose(agent.state.messages.at(-1));
    }
    /** The Thread reopened after a restart: a new agent on the saved
     *  messages, resuming the Claude Code transcript. */
    function reopen(messages: AgentMessage[]) {
      fake.api.start.mockResolvedValue({ resumed: true });
      const agent = makeAgent();
      agent.state.messages = JSON.parse(JSON.stringify(messages));
      return agent;
    }

    it("doesn't book plan-era spend when a reopened Thread switches to an API key", async () => {
      const first = makeAgent();
      await turn(first, "none", 0.02);
      // The resumed CLI continues the total its transcript saved.
      const agent = reopen(first.state.messages);
      expect((await turn(agent, "ANTHROPIC_API_KEY", 0.03)).usage.cost.total).toBeCloseTo(0.01);
      expect(claudeBilledCost(agent.state.messages)).toBeCloseTo(0.01);
    });

    it("books the new turn when the resumed session's total starts over", async () => {
      const first = makeAgent();
      await turn(first, "ANTHROPIC_API_KEY", 0.05);
      // A transcript without a saved total: the CLI counts from zero again.
      const agent = reopen(first.state.messages);
      expect((await turn(agent, "ANTHROPIC_API_KEY", 0.01)).usage.cost.total).toBeCloseTo(0.01);
      expect(claudeBilledCost(agent.state.messages)).toBeCloseTo(0.06);
    });

    it("books only the new turn when the resumed total carries on", async () => {
      const first = makeAgent();
      await turn(first, "ANTHROPIC_API_KEY", 0.05);
      const agent = reopen(first.state.messages);
      expect((await turn(agent, "ANTHROPIC_API_KEY", 0.07)).usage.cost.total).toBeCloseTo(0.02);
      expect(claudeBilledCost(agent.state.messages)).toBeCloseTo(0.07);
    });

    it("books nothing it can't place on a Thread saved before session totals were kept", async () => {
      const first = makeAgent();
      await turn(first, "none", 0.4);
      // As saved by an older build: an unflagged estimate, no session total.
      const reply = first.state.messages.at(-1) as AssistantMessage & { claudeCostTotal?: number };
      delete reply.claudeCostTotal;
      reply.usage.cost.total = 0.4;
      const agent = reopen(first.state.messages);
      // 0.41 may hold plan-era spend; nothing is booked until a known total.
      expect((await turn(agent, "ANTHROPIC_API_KEY", 0.41)).usage.cost.total).toBe(0);
      expect((await turn(agent, "ANTHROPIC_API_KEY", 0.43)).usage.cost.total).toBeCloseTo(0.02);
      expect(claudeBilledCost(agent.state.messages)).toBeCloseTo(0.02);
    });
  });

  it("doesn't count spend on Claude messages saved before billing was tracked", () => {
    const old = { role: "assistant", content: [], usage: { cost: { total: 0.4 } }, claudeSynced: true };
    const billed = { role: "assistant", content: [], usage: { cost: { total: 0.1 } }, claudeBilled: true };
    expect(claudeBilledCost([old, billed])).toBeCloseTo(0.1);
  });

  it("ends the run when the user rejects an approval", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("remove r1"));
    await flush();
    fake.toolUseMessage("t1", "remove_items", { nodes: ["r1"] });
    fake.toolCall({ callId: "c1", name: "remove_items", args: { nodes: ["r1"] } });
    await done;

    expect(fake.api.interrupt).toHaveBeenCalledOnce();
    const last = loose(agent.state.messages.at(-1));
    expect(last).toMatchObject({ role: "toolResult", toolName: "remove_items", details: { rejected: true } });
    // Frames from the cut-off turn are dropped.
    fake.textMessage("late", "Shall I try again?");
    expect(agent.state.messages.at(-1)).toBe(last);
  });

  it("replays canvas activity Claude hasn't seen", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    fake.textMessage("t1", "Hello.");
    fake.result([fake.sent[0]!.uuid], 0.001);
    await done;

    // A quick action run from the canvas, appended the way quickActions.ts does.
    agent.state.messages = [
      ...agent.state.messages,
      user("Quick action: Show interfaces on r1"),
      { role: "assistant", content: [{ type: "toolCall", id: "q1", name: "run_commands", arguments: { batches: [] } }] } as unknown as AgentMessage,
      { role: "toolResult", toolCallId: "q1", toolName: "run_commands", content: [{ type: "text", text: "Gi0/0 up" }] } as unknown as AgentMessage,
    ];
    void agent.prompt(user("anything down?"));
    await flush();
    const text = fake.sent[1]!.content.map((c) => c.text).join("\n");
    expect(text).toContain("<canvas_activity>");
    expect(text).toContain("Quick action: Show interfaces on r1");
    expect(text).toContain("Gi0/0 up");
    expect(text).not.toContain("<topology>");
  });

  it("holds a model change made mid-run until the run ends", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    agent.configure({ id: "opus", name: "Opus", reasoning: true, vision: true }, "high");
    expect(fake.api.configure).not.toHaveBeenCalled();
    fake.textMessage("t1", "Hello.");
    fake.result([fake.sent[0]!.uuid], 0.001);
    await done;
    expect(fake.api.configure).toHaveBeenCalledWith("chat-1", { model: "opus", thinkingLevel: "high" });
  });

  it("settles a run in flight when disposed (thread switched mid-reply)", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    agent.dispose();
    await expect(done).resolves.toBeUndefined();
    expect(fake.api.close).toHaveBeenCalledWith("chat-1");
  });

  it("refuses tool calls that arrive after Stop", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("list"));
    await flush();
    agent.abort();
    await done;
    const callsBefore = vi.mocked(listDevices.execute).mock.calls.length;
    fake.toolCall({ callId: "c9", name: "list_devices", args: {} });
    await flush();
    expect(vi.mocked(listDevices.execute).mock.calls.length).toBe(callsBefore);
    expect(fake.toolResults.at(-1)).toMatchObject({ isError: true });
  });

  /** An approval-gated tool whose prompts the test answers one by one. */
  function gatedTool() {
    const approvals: Array<() => void> = [];
    const signals: AbortSignal[] = [];
    const tool = {
      name: "run_commands",
      executionMode: "sequential",
      label: "Run",
      description: "Run",
      parameters: { type: "object", properties: {} },
      execute: vi.fn(async (_id: string, _p: unknown, signal: AbortSignal) => {
        signals.push(signal);
        await new Promise<void>((r) => approvals.push(r));
        if (signal.aborted) return rejectedResult("Stopped.");
        return { content: [{ type: "text", text: "ran" }], details: null };
      }),
    } as unknown as AgentTool<TSchema>;
    return { tool, approvals, signals };
  }

  function makeGatedAgent(tool: AgentTool<TSchema>) {
    return new ClaudeAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: [listDevices, tool],
      getTopology: () => topo,
      model: { id: "sonnet", name: "Sonnet", reasoning: true, vision: true },
      thinkingLevel: "off",
    });
  }

  it("runs approval-gated tools one at a time when Claude calls several at once", async () => {
    const g = gatedTool();
    const agent = makeGatedAgent(g.tool);
    void agent.prompt(user("configure both"));
    await flush();
    fake.toolCall({ callId: "c1", name: "run_commands", args: { n: 1 } });
    fake.toolCall({ callId: "c2", name: "run_commands", args: { n: 2 } });
    await flush();
    // Only the first approval is up; the second waits its turn.
    expect(g.tool.execute).toHaveBeenCalledTimes(1);
    g.approvals[0]!();
    await flush();
    expect(g.tool.execute).toHaveBeenCalledTimes(2);
    g.approvals[1]!();
    await flush();
    expect(fake.toolResults).toHaveLength(2);
  });

  it("aborts a gated tool's signal on Stop and drops the queued ones", async () => {
    const g = gatedTool();
    const agent = makeGatedAgent(g.tool);
    const done = agent.prompt(user("configure both"));
    await flush();
    fake.toolCall({ callId: "c1", name: "run_commands", args: { n: 1 } });
    fake.toolCall({ callId: "c2", name: "run_commands", args: { n: 2 } });
    await flush();
    agent.abort();
    await done;
    // The open approval resolves after Stop: the tool sees the abort.
    expect(g.signals[0]!.aborted).toBe(true);
    g.approvals[0]!();
    await flush();
    // The queued call never runs.
    expect(g.tool.execute).toHaveBeenCalledTimes(1);
    expect(fake.toolResults.at(-1)).toMatchObject({ isError: true });
  });

  it("ignores a cut-off turn's result that arrives after the drain timeout", async () => {
    vi.useFakeTimers();
    try {
      const agent = makeAgent();
      const first = agent.prompt(user("slow one"));
      await vi.advanceTimersByTimeAsync(0);
      const staleId = fake.sent[0]!.uuid;
      agent.abort();
      await first;
      await vi.advanceTimersByTimeAsync(6_000); // drain gives up
      const second = agent.prompt(user("next"));
      await vi.advanceTimersByTimeAsync(0);
      // The old turn's error result lands late; it must not fail this run.
      fake.frame({ type: "result", subtype: "error_during_execution", is_error: true, user_message_uuids: [staleId] });
      fake.textMessage("t2", "Done.");
      fake.result([fake.sent[1]!.uuid], 0.002);
      await expect(second).resolves.toBeUndefined();
      expect(loose(agent.state.messages.at(-1)).content[0].text).toBe("Done.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("matches tool results to their call whatever the argument key order", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("two lists"));
    await flush();
    fake.stream({ type: "message_start", message: { id: "m1", model: "claude-x", usage: {} } });
    for (const [i, id, input] of [[0, "a", { x: 1, y: 2 }], [1, "b", { x: 3, y: 4 }]] as const) {
      fake.stream({ type: "content_block_start", index: i, content_block: { type: "tool_use", id, name: "mcp__opennetops__list_devices" } });
      fake.stream({ type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
      fake.stream({ type: "content_block_stop", index: i });
    }
    fake.stream({ type: "message_stop" });
    // MCP hands the args back with keys in another order.
    fake.toolCall({ callId: "c2", name: "list_devices", args: { y: 4, x: 3 } });
    fake.toolCall({ callId: "c1", name: "list_devices", args: { y: 2, x: 1 } });
    await flush();
    const ids = agent.state.messages.filter((m) => m.role === "toolResult").map((m) => (m as ToolResultMessage).toolCallId);
    expect(ids).toEqual(["b", "a"]);
    fake.result([fake.sent[0]!.uuid], 0.001);
    await done;
  });

  it("doesn't mark a message seen when it never reached Claude", async () => {
    const agent = makeAgent();
    fake.api.send.mockRejectedValueOnce(new Error("Claude Code isn't installed"));
    await expect(agent.prompt(user("first"))).rejects.toThrow("isn't installed");
    void agent.prompt(user("second"));
    await flush();
    const text = fake.sent[0]!.content.map((c) => c.text).join(" ");
    expect(text).toContain("first"); // replayed
    expect(text).toContain("<topology>"); // still never delivered before
  });

  it("keeps a failed run as Claude Code's last error, for Settings", async () => {
    useHarnessErrors.setState({ last: {} });
    const agent = makeAgent();
    fake.api.send.mockRejectedValueOnce(new Error("Claude Code isn't installed"));
    await expect(agent.prompt(user("first"))).rejects.toThrow("isn't installed");
    expect(useHarnessErrors.getState().last.claude).toMatchObject({
      message: "Claude Code isn't installed",
      seen: false,
    });
  });
});
