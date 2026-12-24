import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { fakeClaudeApi, fakeTools, flush, topology, user } from "./cliAgentFakes";
import { loose } from "./looseMessage";
import { ClaudeAgent } from "./claudeAgent";
import { claudeBilledCost } from "./claudeStream";
import type { TopologyView } from "./tools";

describe("ClaudeAgent", () => {
  let fake: ReturnType<typeof fakeClaudeApi>;
  let topo: TopologyView;
  let tools: ReturnType<typeof fakeTools>;

  function makeAgent() {
    return new ClaudeAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: Object.values(tools),
      getTopology: () => topo,
      model: { id: "sonnet", name: "Sonnet", reasoning: true, vision: true },
      thinkingLevel: "off",
    });
  }

  beforeEach(() => {
    tools = fakeTools();
    fake = fakeClaudeApi();
    topo = { ...topology, selected_devices: ["r1"] };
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
    topo = topology;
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

});
