import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { ClaudeAgent } from "./claudeAgent";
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
  } as unknown as AgentTool<any>;
  const removeItems = {
    name: "remove_items",
    label: "Remove",
    description: "Remove",
    parameters: { type: "object", properties: {} },
    execute: vi.fn(async () => rejectedResult("User rejected the topology change.")),
  } as unknown as AgentTool<any>;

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

    fake.toolUseMessage("t1", "list_devices", {});
    fake.toolCall({ callId: "c1", name: "list_devices", args: {} });
    await flush();
    expect(fake.toolResults).toEqual([{ content: [{ type: "text", text: "Devices: r1" }] }]);

    fake.textMessage("t2", "r1 is a fake router.");
    fake.result([first.uuid], 0.01);
    await done;

    const msgs = agent.state.messages as any[];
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
    expect((agent.state.messages.at(-1) as any).usage.cost.total).toBeCloseTo(0.005);

    // The canvas changed: the topology goes along again.
    topo = { ...topology, selected_devices: [] };
    void agent.prompt(user("and now?"));
    await flush();
    expect(fake.sent[2]!.content[0]!.text).toContain("<topology>");
    expect(fake.sent[2]!.content[0]!.text).not.toContain("Selected on canvas");
  });

  it("ends the run when the user rejects an approval", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("remove r1"));
    await flush();
    fake.toolUseMessage("t1", "remove_items", { nodes: ["r1"] });
    fake.toolCall({ callId: "c1", name: "remove_items", args: { nodes: ["r1"] } });
    await done;

    expect(fake.api.interrupt).toHaveBeenCalledOnce();
    const last = agent.state.messages.at(-1) as any;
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
      { role: "assistant", content: [{ type: "toolCall", id: "q1", name: "run_commands", arguments: { batches: [] } }] } as any,
      { role: "toolResult", toolCallId: "q1", toolName: "run_commands", content: [{ type: "text", text: "Gi0/0 up" }] } as any,
    ];
    void agent.prompt(user("anything down?"));
    await flush();
    const text = fake.sent[1]!.content.map((c) => c.text).join("\n");
    expect(text).toContain("<canvas_activity>");
    expect(text).toContain("Quick action: Show interfaces on r1");
    expect(text).toContain("Gi0/0 up");
    expect(text).not.toContain("<topology>");
  });
});
