import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fakeAgyApi, fakeTools, flush, topology, user } from "./cliAgentFakes";
import { loose } from "./looseMessage";
import { AntigravityAgent, usageFrom } from "./antigravityAgent";
import { emptyUsage } from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";

describe("AntigravityAgent", () => {
  let fake: ReturnType<typeof fakeAgyApi>;
  let tools: ReturnType<typeof fakeTools>;

  function makeAgent() {
    return new AntigravityAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: Object.values(tools),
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
    tools = fakeTools();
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
    expect(tools.listDevices.execute).toHaveBeenCalledWith("call_1", {}, expect.anything());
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

  it("replays everything after agy lost the session mid-chat", async () => {
    install(fakeAgyApi(true));
    const agent = makeAgent();
    agent.state.messages = [{ ...user("seen"), agySynced: true } as unknown as AgentMessage];
    fake.sessionReset();
    void agent.prompt(user("again"));
    await flush();
    expect(fake.sent[0]![1]!.text).toContain("User: seen");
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
