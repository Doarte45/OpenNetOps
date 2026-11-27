import { describe, expect, it, vi } from "vitest";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type ToolCall,
} from "@earendil-works/pi-ai";
import type { SidecarClient } from "../lib/sidecar";
import { createPiAgent } from "./agent";
import type { ApprovalDecision } from "./tools";
import { createOperationRunner } from "./operationRunner";
import type { OperationRecord } from "./operationHistoryStore";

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
  const agent = createPiAgent({
    sidecar: { chatBaseUrl: "http://localhost/v1", authToken: "t" } as SidecarClient,
    getTopology: () => ({
      devices: [{ name: "sim1", vendor: "fake", mgmt_ip: "", tags: [] }],
      links: [],
      selected_devices: [],
    }),
    requestApproval: async () => decision,
    runner: createOperationRunner({
      sidecar: { execute: async () => ({ batches: [] }) },
      requestApproval: async () => decision,
      requestUnlock: async () => true,
      isVaultUnlocked: () => true,
      getDevices: () => [{ name: "sim1", vendor: "fake" }],
      getDocument: () => ({ filePath: null, loadSeq: 0 }),
      setRuntimeStatus: () => {},
      recordOperation: (input) => ({ ...input, id: "x", status: "ok" }) as OperationRecord,
    }),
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

describe("messages queued mid-run", () => {
  const userTexts = (messages: unknown[]) =>
    messages.flatMap((m) => {
      const msg = m as { role: string; content: unknown };
      if (msg.role !== "user" || !Array.isArray(msg.content)) return [];
      return msg.content.flatMap((c: { type: string; text?: string }) =>
        c.type === "text" ? [c.text] : [],
      );
    });
  const steerMessage = (text: string) => ({
    role: "user" as const,
    content: [{ type: "text" as const, text }],
    timestamp: Date.now(),
  });

  it("go into the conversation after the current step", async () => {
    const { agent, calls } = agentWith("approve", [
      assistant([listCall]),
      assistant([{ type: "text", text: "Done." }]),
    ]);
    agent.subscribe((e) => {
      if (e.type === "tool_execution_start") agent.steer(steerMessage("also check r2"));
    });
    await agent.prompt("what do I have?");
    expect(calls.count).toBe(2);
    expect(userTexts(agent.state.messages)).toEqual(["what do I have?", "also check r2"]);
    expect(agent.hasQueuedMessages()).toBe(false);
  });

  it("survive a rejection and are sent by continue()", async () => {
    const { agent, calls } = agentWith("reject", [
      assistant([configCall]),
      assistant([{ type: "text", text: "OK, only r2 then." }]),
    ]);
    agent.subscribe((e) => {
      if (e.type === "tool_execution_start") agent.steer(steerMessage("just do r2"));
    });
    await agent.prompt("set the hostname");
    expect(calls.count).toBe(1);
    expect(agent.hasQueuedMessages()).toBe(true);
    await agent.continue();
    expect(calls.count).toBe(2);
    expect(userTexts(agent.state.messages)).toEqual(["set the hostname", "just do r2"]);
  });
});
