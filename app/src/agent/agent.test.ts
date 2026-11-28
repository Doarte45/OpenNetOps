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
  const fn: StreamFn = (_model, _context, options) => {
    const message = replies[Math.min(calls.count++, replies.length - 1)];
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      // Like a real provider, a request made after Stop ends as aborted.
      if (options?.signal?.aborted) {
        const aborted: AssistantMessage = { ...message, content: [], stopReason: "aborted" };
        stream.push({ type: "error", reason: "aborted", error: aborted });
        return;
      }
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

describe("system prompt (pi 1.x keeps it in the transcript)", () => {
  it("starts a new agent's transcript with one system message, sent with every request", async () => {
    const seen: unknown[][] = [];
    const { agent } = agentWith("approve", [assistant([{ type: "text", text: "Hi." }])]);
    const replay = agent.streamFunction;
    agent.streamFunction = (model, context, options) => {
      seen.push([...context.messages]);
      return replay(model, context, options);
    };
    expect(agent.state.messages).toHaveLength(1);
    expect(agent.state.messages[0]).toMatchObject({ role: "system" });
    expect(agent.state.systemPrompt).toContain("OpenNetOps");
    await agent.prompt("hello");
    expect((seen[0][0] as { role: string }).role).toBe("system");
    expect(seen[0].filter((m) => (m as { role: string }).role === "system")).toHaveLength(1);
  });
});

describe("Stop while an approval is up", () => {
  it("runs nothing, answers every call in the batch and asks the model nothing more", async () => {
    let decide: (d: ApprovalDecision) => void = () => {};
    const approval = new Promise<ApprovalDecision>((resolve) => (decide = resolve));
    const { agent, calls } = agentWith("approve", [
      assistant([configCall, listCall]),
      assistant([{ type: "text", text: "never" }]),
    ]);
    // Swap the runner's approval for one we control: the user hits Stop
    // while it's on screen, and the app then settles it (cancelApprovals).
    agent.subscribe((e) => {
      if (e.type === "tool_execution_start" && e.toolName === "run_commands") {
        queueMicrotask(() => {
          agent.abort();
          decide("reject");
        });
      }
    });
    const executed: unknown[] = [];
    const runCommands = agent.state.tools.find((t) => t.name === "run_commands")!;
    const original = runCommands.execute;
    runCommands.execute = async (id, params, signal, onUpdate) => {
      await approval;
      if (signal?.aborted) throw new Error("Operation aborted");
      executed.push(params);
      return original(id, params, signal, onUpdate);
    };
    await agent.prompt("set the hostname").catch(() => {});
    expect(executed).toHaveLength(0);
    // The loop's follow-up request ends as aborted at once; no new reply.
    expect(calls.count).toBeLessThanOrEqual(2);
    expect(agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
    const results = agent.state.messages.filter((m) => m.role === "toolResult") as {
      toolCallId: string;
      isError: boolean;
    }[];
    expect(results.map((r) => r.toolCallId).sort()).toEqual(["c1", "c2"]);
    expect(results.every((r) => r.isError)).toBe(true);
  });
});
