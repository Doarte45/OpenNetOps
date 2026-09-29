import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type ToolCall,
} from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { createAgent } from "./agent";
import type { ApprovalDecision } from "./tools";

vi.mock("../editor/topologyStore", () => ({
  genId: () => "id",
  useTopology: { getState: () => ({ filePath: null, nodes: [], links: [] }) },
}));

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistant(content: AssistantMessage["content"]): AssistantMessage {
  const toolUse = content.some((c) => c.type === "toolCall");
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "openrouter",
    model: "test",
    usage,
    stopReason: toolUse ? "toolUse" : "stop",
    timestamp: Date.now(),
  };
}

/** A stream function that replays one scripted assistant message per call. */
function scripted(replies: AssistantMessage[]) {
  const calls = { count: 0 };
  const fn: StreamFn = () => {
    const message = replies[Math.min(calls.count++, replies.length - 1)];
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({
        type: "done",
        reason: message.stopReason as "stop" | "toolUse",
        message,
      });
    });
    return stream;
  };
  return { fn, calls };
}

const configCall: ToolCall = {
  type: "toolCall",
  id: "c1",
  name: "run_commands",
  arguments: { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] },
};
const listCall: ToolCall = { type: "toolCall", id: "c2", name: "list_devices", arguments: {} };

function agentWith(decision: ApprovalDecision, replies: AssistantMessage[]) {
  const agent = createAgent({
    sidecar: { chatBaseUrl: "http://localhost/v1", authToken: "t" } as SidecarClient,
    getTopology: () => ({
      devices: [{ name: "sim1", vendor: "fake", mgmt_ip: "", tags: [] }],
      links: [],
      selected_devices: [],
    }),
    requestApproval: async () => decision,
    isVaultUnlocked: () => true,
    requestUnlock: async () => true,
  });
  const stream = scripted(replies);
  agent.streamFunction = stream.fn;
  return { agent, calls: stream.calls };
}

describe("approval rejection", () => {
  it("ends the run without giving the model another turn", async () => {
    const { agent, calls } = agentWith("reject", [
      assistant([configCall]),
      assistant([{ type: "text", text: "Let me try that again." }]),
    ]);
    await agent.prompt("set the hostname");
    expect(calls.count).toBe(1);
    const last = agent.state.messages[agent.state.messages.length - 1] as {
      role: string;
      details: unknown;
    };
    expect(last.role).toBe("toolResult");
    expect(last.details).toEqual({ rejected: true });
  });

  it("ends the run even when another tool ran in the same batch", async () => {
    const { agent, calls } = agentWith("reject", [
      assistant([listCall, configCall]),
      assistant([{ type: "text", text: "Let me try that again." }]),
    ]);
    await agent.prompt("set the hostname");
    expect(calls.count).toBe(1);
  });

  it("keeps going when nothing was rejected", async () => {
    const { agent, calls } = agentWith("reject", [
      assistant([listCall]),
      assistant([{ type: "text", text: "You have one device." }]),
    ]);
    await agent.prompt("what do I have?");
    expect(calls.count).toBe(2);
  });
});
