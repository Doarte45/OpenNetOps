import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { fakeCodexApi, fakeTools, flush, topology, user } from "./cliAgentFakes";
import { loose } from "./looseMessage";
import { CodexAgent, usageFrom } from "./codexAgent";
import { emptyUsage } from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";

describe("CodexAgent", () => {
  let fake: ReturnType<typeof fakeCodexApi>;
  let tools: ReturnType<typeof fakeTools>;

  function makeAgent() {
    return new CodexAgent({
      key: "chat-1",
      systemPrompt: "sys",
      tools: Object.values(tools),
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
    tools = fakeTools();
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
