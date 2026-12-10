import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import { loose } from "./looseMessage";
import { CodexAgent, usageFrom } from "./codexAgent";
import { emptyUsage } from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";
import { rejectedResult, type TopologyView } from "./tools";

/** A stand-in for window.api.codex: records what the agent sends and lets the
 *  test play app-server notifications back, shaped like a real Codex 0.170
 *  session's. */
function fakeCodexApi(resumed = false) {
  const sent: Array<{ id: string; input: Array<{ type: string; text?: string; url?: string }> }> = [];
  const toolResults: Array<{ callId: string; result: unknown }> = [];
  let onEvent: (key: string, method: string, params: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  let onThreadReset: (key: string) => void = () => {};
  const api = {
    start: vi.fn(async () => ({ resumed })),
    send: vi.fn(async (_key: string, id: string, input: never) => {
      sent.push({ id, input });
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
    onReset: (cb: typeof onThreadReset) => ((onThreadReset = cb), () => {}),
  };
  const ev = (method: string, params: Record<string, unknown> = {}) =>
    onEvent("chat-1", method, { threadId: "th-1", turnId: "turn-1", ...params });
  return {
    api,
    sent,
    toolResults,
    ev,
    threadReset: () => onThreadReset("chat-1"),
    toolCall(callId: string, name: string, args: unknown) {
      ev("item/started", { item: { type: "dynamicToolCall", id: callId, tool: name, arguments: args, status: "inProgress" } });
      onToolCall("chat-1", { callId: `7:${callId}`, toolCallId: callId, name, args });
    },
    agentMessage(id: string, text: string) {
      ev("item/started", { item: { type: "agentMessage", id, text: "" } });
      ev("item/agentMessage/delta", { itemId: id, delta: text.slice(0, 3) });
      ev("item/agentMessage/delta", { itemId: id, delta: text.slice(3) });
      ev("item/completed", { item: { type: "agentMessage", id, text } });
    },
    usage(input: number, cached: number, output: number, window = 258_400) {
      const b = { totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 };
      ev("thread/tokenUsage/updated", { tokenUsage: { total: b, last: b, modelContextWindow: window } });
    },
    completed(status = "completed", error: unknown = null) {
      ev("turn/completed", { turn: { id: "turn-1", status, error, items: [] } });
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

describe("CodexAgent", () => {
  let fake: ReturnType<typeof fakeCodexApi>;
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
    return new CodexAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: [listDevices, removeItems],
      getTopology: () => topology,
      model: { id: "gpt-6-luna", name: "GPT-6-Luna", reasoning: true, vision: true },
      thinkingLevel: "low",
    });
  }

  function install(f: ReturnType<typeof fakeCodexApi>) {
    fake = f;
    (globalThis as { window?: unknown }).window = { api: { codex: f.api } };
  }

  beforeEach(() => {
    install(fakeCodexApi());
    useHarnessErrors.setState({ last: {} });
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("injects the topology, bridges a dynamic tool call and streams the answer", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("what's on the canvas?"));
    await flush();

    const first = fake.sent[0]!;
    expect(first.input[0]!.text).toContain("<topology>");
    expect(first.input[0]!.text).toContain("r1 (fake, 10.0.0.1)");
    expect(first.input.at(-1)).toEqual({ type: "text", text: "what's on the canvas?", text_elements: [] });

    fake.ev("turn/started", { turn: { id: "turn-1", status: "inProgress" } });
    fake.toolCall("exec-1", "list_devices", {});
    await flush();
    expect(fake.toolResults).toEqual([
      { callId: "7:exec-1", result: { content: [{ type: "text", text: "Devices: r1" }] } },
    ]);
    fake.usage(5245, 0, 21);

    fake.agentMessage("msg-1", "r1 is a fake router.");
    expect(loose(agent.state.streamingMessage).content[0].text).toBe("r1 is a fake router.");
    fake.usage(5326, 5120, 68);
    fake.completed();
    await done;

    const msgs = agent.state.messages.map(loose);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(msgs[0].content).toEqual([{ type: "text", text: "what's on the canvas?" }]);
    expect(msgs[1].content[0]).toMatchObject({ type: "toolCall", id: "exec-1", name: "list_devices" });
    expect(msgs[1].stopReason).toBe("toolUse");
    expect(msgs[2]).toMatchObject({ toolCallId: "exec-1", toolName: "list_devices", isError: false });
    expect(msgs[3].content[0].text).toBe("r1 is a fake router.");
    expect(msgs[3].usage).toMatchObject({ input: 206, cacheRead: 5120, output: 68 });
    expect(agent.state.model.contextWindow).toBe(258_400);
    expect(agent.state.isStreaming).toBe(false);

    // Same canvas next turn: no topology block.
    void agent.prompt(user("thanks"));
    await flush();
    expect(fake.sent[1]!.input).toEqual([{ type: "text", text: "thanks", text_elements: [] }]);
  });

  it("sends images as data URLs", async () => {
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
    expect(fake.sent[0]!.input.at(-1)).toEqual({ type: "image", url: "data:image/png;base64,AAAA" });
  });

  it("fails the run with the turn's error", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("hi"));
    await flush();
    fake.ev("error", { error: { message: "model not supported" }, willRetry: false });
    fake.completed("failed", { message: "The model is not supported." });
    await expect(done).rejects.toThrow("Codex: The model is not supported.");
    expect(agent.state.isStreaming).toBe(false);
    expect(useHarnessErrors.getState().last.codex).toMatchObject({
      threadId: "chat-1",
      message: "Codex: The model is not supported.",
    });
  });

  it("ends the run on a rejected approval and refuses later tool calls", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("remove r1"));
    await flush();
    fake.toolCall("exec-1", "remove_items", { ids: ["r1"] });
    await done;
    expect(fake.api.interrupt).toHaveBeenCalled();
    expect(loose(agent.state.messages.at(-1)).details).toEqual({ rejected: true });

    // A straggler from the interrupted turn is refused, not run.
    fake.toolCall("exec-2", "list_devices", {});
    await flush();
    expect(fake.toolResults.at(-1)).toEqual({
      callId: "7:exec-2",
      result: { content: [{ type: "text", text: "Stopped by the user." }], isError: true },
    });
  });

  it("replays the conversation into a thread that couldn't be resumed", async () => {
    install(fakeCodexApi(false));
    const agent = makeAgent();
    agent.state.messages = [
      user("earlier question"),
      { role: "assistant", content: [{ type: "text", text: "earlier answer" }], codexSynced: true } as unknown as AgentMessage,
    ];
    void agent.prompt(user("follow-up"));
    await flush();
    const text = fake.sent[0]!.input[0]!.text!;
    expect(text).toContain("<earlier_conversation>");
    expect(text).toContain("User: earlier question");
    expect(text).toContain("Assistant: earlier answer");
  });

  it("only replays what Codex missed when the thread resumed", async () => {
    install(fakeCodexApi(true));
    const agent = makeAgent();
    agent.state.messages = [
      { ...user("seen"), codexSynced: true } as unknown as AgentMessage,
      { role: "assistant", content: [{ type: "text", text: "seen too" }], codexSynced: true } as unknown as AgentMessage,
      user("Quick action: show version on r1"),
      { role: "assistant", content: [{ type: "toolCall", toolCallId: "q1", name: "run_commands", arguments: {} }] } as unknown as AgentMessage,
    ];
    void agent.prompt(user("what did that show?"));
    await flush();
    const text = fake.sent[0]!.input[0]!.text!;
    expect(text).toContain("<canvas_activity>");
    expect(text).toContain("Quick action: show version on r1");
    expect(text).not.toContain("seen too");
  });

  it("drops events from an interrupted turn until it ends", async () => {
    const agent = makeAgent();
    const done = agent.prompt(user("long task"));
    await flush();
    fake.agentMessage("msg-1", "partial");
    agent.abort();
    await done;
    const count = agent.state.messages.length;
    fake.agentMessage("msg-2", "late");
    expect(agent.state.messages.length).toBe(count);
    fake.completed("interrupted");
    // Stop isn't an error: Settings doesn't show it or light the gear.
    expect(useHarnessErrors.getState().last).toEqual({});

    const next = agent.prompt(user("again"));
    await flush();
    fake.agentMessage("msg-3", "fresh");
    fake.completed();
    await next;
    expect(loose(agent.state.messages.at(-1)).content[0].text).toBe("fresh");
  });

  it("applies model changes per turn without restarting", () => {
    const agent = makeAgent();
    agent.configure({ id: "gpt-5.6-terra", name: "Terra", reasoning: true, vision: true }, "high");
    expect(agent.state.model.id).toBe("gpt-5.6-terra");
    expect(agent.state.thinkingLevel).toBe("high");
  });
});

describe("usageFrom", () => {
  it("separates cached input from fresh input", () => {
    const u = emptyUsage();
    usageFrom({ inputTokens: 1000, cachedInputTokens: 800, outputTokens: 50, cacheWriteInputTokens: 0 }, u);
    expect(u).toMatchObject({ input: 200, cacheRead: 800, output: 50, totalTokens: 1050 });
  });
});
