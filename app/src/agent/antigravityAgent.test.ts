import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { loose } from "./looseMessage";
import { AntigravityAgent, usageFrom } from "./antigravityAgent";
import { emptyUsage } from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";
import { rejectedResult, type TopologyView } from "./tools";

type Content = Array<{ type: string; text?: string; mimeType?: string; data?: string }>;

/** A stand-in for window.api.antigravity: records what the agent sends and
 *  lets the test play ACP session/update notifications back, shaped like a
 *  real agy 1.5.14 session's. */
function fakeAgyApi(resumed = false) {
  const sent: Content[] = [];
  const toolResults: Array<{ callId: string; result: unknown }> = [];
  let onEvent: (key: string, kind: string, payload: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  let onSessionReset: (key: string) => void = () => {};
  const api = {
    start: vi.fn(async () => ({ resumed })),
    send: vi.fn(async (_key: string, content: Content) => {
      sent.push(content);
    }),
    compact: vi.fn(async () => {}),
    interrupt: vi.fn(async () => {}),
    configure: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    toolResult: vi.fn(async (_key: string, callId: string, result: unknown) => {
      toolResults.push({ callId, result });
    }),
    complete: vi.fn(),
    onEvent: (cb: typeof onEvent) => ((onEvent = cb), () => {}),
    onToolCall: (cb: typeof onToolCall) => ((onToolCall = cb), () => {}),
    onClosed: () => () => {},
    onReset: (cb: typeof onSessionReset) => ((onSessionReset = cb), () => {}),
  };
  const update = (u: Record<string, unknown>) => onEvent("chat-1", "update", u);
  return {
    api,
    sent,
    toolResults,
    update,
    sessionReset: () => onSessionReset("chat-1"),
    /** agy's tool_call update (sent twice, as agy does), then the MCP call. */
    toolCall(toolCallId: string, name: string, args: Record<string, unknown>) {
      const u = {
        sessionUpdate: "tool_call",
        toolCallId,
        name: `mcp_opennetops_${name}`,
        args: { ...args, toolSummary: "x" },
        rawInput: { ...args, toolSummary: "x" },
        status: "in_progress",
        kind: "other",
      };
      update(u);
      update({ ...u, status: "pending" });
      onToolCall("chat-1", { callId: `rpc-${toolCallId}`, toolCallId, name, args });
    },
    /** Only the MCP call, with no tool_call update before it. */
    mcpCallOnly(toolCallId: string, name: string, args: Record<string, unknown>) {
      onToolCall("chat-1", { callId: `rpc-${toolCallId}`, toolCallId, name, args });
    },
    builtinCall(toolCallId: string, name: string) {
      update({ sessionUpdate: "tool_call", toolCallId, name, args: {}, status: "in_progress", kind: "execute" });
    },
    say(text: string) {
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.slice(0, 3) } });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.slice(3) } });
    },
    think(text: string) {
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text } });
    },
    end(stopReason = "end_turn", usage: unknown = null) {
      onEvent("chat-1", "end", { stopReason, usage });
    },
    error(message: string) {
      onEvent("chat-1", "error", { message });
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

const topology: TopologyView = {
  devices: [{ name: "r1", vendor: "fake", mgmt_ip: "10.0.0.1", tags: [] }],
  links: [],
  selected_devices: [],
};

function user(text: string) {
  return { role: "user" as const, content: [{ type: "text" as const, text }], timestamp: Date.now() };
}

describe("AntigravityAgent", () => {
  let fake: ReturnType<typeof fakeAgyApi>;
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
    return new AntigravityAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: [listDevices, removeItems],
      getTopology: () => topology,
      model: { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash", reasoning: true, vision: true },
      thinkingLevel: "low",
    });
  }

  function install(f: ReturnType<typeof fakeAgyApi>) {
    fake = f;
    (globalThis as { window?: unknown }).window = { api: { antigravity: f.api } };
  }

  beforeEach(() => {
    install(fakeAgyApi());
    useHarnessErrors.setState({ last: {} });
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("sends the user's text first, then the topology; bridges a tool call and streams the answer", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("what's on the canvas?"));
    await flush();

    const first = fake.sent[0]!;
    expect(first[0]).toEqual({ type: "text", text: "what's on the canvas?" });
    expect(first[1]!.text).toContain("<topology>");
    expect(first[1]!.text).toContain("r1 (fake, 10.0.0.1)");

    fake.update({ sessionUpdate: "available_commands_update", availableCommands: [] });
    fake.think("Let me look.");
    fake.toolCall("call_1", "list_devices", {});
    await flush();
    expect(listDevices.execute).toHaveBeenCalledWith("call_1", {}, expect.anything());
    expect(fake.toolResults).toEqual([
      { callId: "rpc-call_1", result: { content: [{ type: "text", text: "Devices: r1" }] } },
    ]);

    fake.say("r1 is a fake router.");
    expect(loose(agent.state.streamingMessage).content[0].text).toBe("r1 is a fake router.");
    fake.update({ sessionUpdate: "usage_update", used: 10_005, size: 1_048_576 });
    // As agy 1.5.14 reports it: input excludes the cached tokens.
    fake.end("end_turn", { inputTokens: 11434, outputTokens: 47, cachedReadTokens: 7218, thoughtTokens: 9, totalTokens: 18708 });
    await done;

    const msgs = agent.state.messages.map(loose);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    // agy's tool_call arrives twice and carries a toolSummary; neither shows.
    expect(msgs[1].content).toEqual([
      { type: "thinking", thinking: "Let me look." },
      { type: "toolCall", id: "call_1", name: "list_devices", arguments: {} },
    ]);
    expect(msgs[1].stopReason).toBe("toolUse");
    expect(msgs[2]).toMatchObject({ toolCallId: "call_1", toolName: "list_devices", isError: false });
    expect(msgs[3].content).toEqual([{ type: "text", text: "r1 is a fake router." }]);
    expect(msgs[3].usage).toMatchObject({ input: 11434, cacheRead: 7218, output: 56, totalTokens: 18708 });
    expect(agent.state.model.contextWindow).toBe(1_048_576);
    expect(agent.state.isStreaming).toBe(false);

    // Same canvas next turn: no topology block.
    void agent.prompt(user("thanks"));
    await flush();
    expect(fake.sent[1]).toEqual([{ type: "text", text: "thanks" }]);
  });

  it("hides built-in tool calls (main's gate denies them)", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("write a file"));
    await flush();
    fake.builtinCall("call_9", "write_file");
    fake.say("The write_file tool is turned off here.");
    fake.end();
    await done;
    const msgs = agent.state.messages.map(loose);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(msgs[1].content).toEqual([{ type: "text", text: "The write_file tool is turned off here." }]);
  });

  it("shows a tool call even when agy sent no tool_call update for it", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("list"));
    await flush();
    fake.mcpCallOnly("mcp-1", "list_devices", { verbose: true });
    await flush();
    fake.end();
    await done;
    const msgs = agent.state.messages.map(loose);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "toolResult"]);
    expect(msgs[1].content).toEqual([{ type: "toolCall", id: "mcp-1", name: "list_devices", arguments: { verbose: true } }]);
    expect(msgs[2]).toMatchObject({ toolCallId: "mcp-1", isError: false });
  });

  it("sends images as ACP image blocks", async () => {
    const agent = makeAgent();
    void agent.prompt({
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
      ],
      timestamp: Date.now(),
    });
    await flush();
    expect(fake.sent[0]![1]).toEqual({ type: "image", mimeType: "image/png", data: "AAAA" });
  });

  it("fails the run with the turn's error", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    fake.error("Antigravity doesn't offer the model \"x\" to this account.");
    await expect(done).rejects.toThrow('Antigravity: Antigravity doesn\'t offer the model "x"');
    expect(agent.state.isStreaming).toBe(false);
    expect(useHarnessErrors.getState().last.antigravity?.message).toMatch(/^Antigravity: Antigravity doesn't offer/);
  });

  it("ends the run on a rejected approval and refuses later tool calls", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("remove r1"));
    await flush();
    fake.toolCall("call_1", "remove_items", { ids: ["r1"] });
    await done;
    expect(fake.api.interrupt).toHaveBeenCalled();
    expect(loose(agent.state.messages.at(-1)).details).toEqual({ rejected: true });

    // A straggler from the cancelled turn is refused, not run.
    fake.toolCall("call_2", "list_devices", {});
    await flush();
    expect(fake.toolResults.at(-1)).toEqual({
      callId: "rpc-call_2",
      result: { content: [{ type: "text", text: "Stopped by the user." }], isError: true },
    });
  });

  it("replays the conversation into a session that couldn't be resumed", async () => {
    install(fakeAgyApi(false));
    const agent = makeAgent();
    agent.state.messages = [
      user("earlier question"),
      { role: "assistant", content: [{ type: "text", text: "earlier answer" }], agySynced: true } as unknown as AgentMessage,
    ];
    void agent.prompt(user("follow-up"));
    await flush();
    const text = fake.sent[0]![1]!.text!;
    expect(text).toContain("<earlier_conversation>");
    expect(text).toContain("User: earlier question");
    expect(text).toContain("Assistant: earlier answer");
  });

  it("only replays what agy missed when the session resumed", async () => {
    install(fakeAgyApi(true));
    const agent = makeAgent();
    agent.state.messages = [
      { ...user("seen"), agySynced: true } as unknown as AgentMessage,
      { role: "assistant", content: [{ type: "text", text: "seen too" }], agySynced: true } as unknown as AgentMessage,
      user("Quick action: show version on r1"),
      { role: "assistant", content: [{ type: "toolCall", toolCallId: "q1", name: "run_commands", arguments: {} }] } as unknown as AgentMessage,
    ];
    void agent.prompt(user("what did that show?"));
    await flush();
    const text = fake.sent[0]![1]!.text!;
    expect(text).toContain("<canvas_activity>");
    expect(text).toContain("Quick action: show version on r1");
    expect(text).not.toContain("seen too");
  });

  it("replays everything after agy lost the session mid-chat", async () => {
    install(fakeAgyApi(true));
    const agent = makeAgent();
    agent.state.messages = [{ ...user("seen"), agySynced: true } as unknown as AgentMessage];
    fake.sessionReset();
    void agent.prompt(user("again"));
    await flush();
    expect(fake.sent[0]![1]!.text).toContain("User: seen");
  });

  it("drops events from a cancelled turn until it ends", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("long task"));
    await flush();
    fake.say("partial");
    agent.abort();
    await done;
    expect(fake.api.interrupt).toHaveBeenCalled();
    expect(loose(agent.state.messages.at(-1)).stopReason).toBe("aborted");
    const count = agent.state.messages.length;
    fake.say("late");
    expect(agent.state.messages.length).toBe(count);
    expect(useHarnessErrors.getState().last).toEqual({});
    fake.end("cancelled");

    const next = agent.prompt(user("again"));
    await flush();
    fake.say("fresh");
    fake.end();
    await next;
    expect(loose(agent.state.messages.at(-1)).content[0].text).toBe("fresh");
  });

  it("compacts without adding agy's reply to the chat", async () => {
    const agent = makeAgent();
    const done = agent.compactNative();
    await flush();
    expect(fake.api.compact).toHaveBeenCalledWith("chat-1");
    fake.say("Compacted the conversation.");
    fake.end();
    await done;
    expect(agent.state.messages).toEqual([]);
  });

  it("applies model changes before the next turn without restarting", async () => {
    const agent = makeAgent();
    void agent.prompt(user("hi"));
    await flush();
    fake.end();
    agent.configure({ id: "gemini-4-neon", name: "Gemini 4 Neon", reasoning: true, vision: true }, "high");
    expect(agent.state.model.id).toBe("gemini-4-neon");
    expect(fake.api.configure).toHaveBeenCalledWith("chat-1", { model: "gemini-4-neon", thinkingLevel: "high" });
  });
});

describe("usageFrom", () => {
  it("keeps cached input apart and counts thinking as output", () => {
    const u = emptyUsage();
    usageFrom({ inputTokens: 200, cachedReadTokens: 800, outputTokens: 50, thoughtTokens: 20, cachedWriteTokens: 0 }, u);
    expect(u).toMatchObject({ input: 200, cacheRead: 800, output: 70, totalTokens: 1070 });
  });
});
