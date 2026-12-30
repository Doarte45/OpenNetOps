// Test helper: stand-ins for window.api's CLI harnesses, one per harness, and
// a driver over each (HARNESS_CASES) that lets one suite run against all
// three. Imported by tests only.
import { vi } from "vitest";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { TSchema } from "typebox";
import type { CliHarness, SyncedFlag } from "../types/harness";
import { AntigravityAgent } from "./antigravityAgent";
import { ClaudeAgent } from "./claudeAgent";
import type { CliAgentOptions } from "./cliAgentBase";
import { CodexAgent } from "./codexAgent";
import type { CliAgent } from "./harnessRegistry";
import { rejectedResult, type TopologyView } from "./tools";

type AgyContent = Array<{ type: string; text?: string; mimeType?: string; data?: string }>;

export const flush = () => new Promise((r) => setTimeout(r, 0));

export function user(text: string) {
  return { role: "user" as const, content: [{ type: "text" as const, text }], timestamp: Date.now() };
}

export const topology: TopologyView = {
  devices: [{ name: "r1", vendor: "fake", mgmt_ip: "10.0.0.1", tags: [] }],
  links: [],
  selected_devices: [],
};

/** A tool that answers at once, and one the user rejects. */
export function fakeTools() {
  const tool = (name: string, execute: AgentTool<TSchema>["execute"]) =>
    ({
      name,
      label: name,
      description: name,
      parameters: { type: "object", properties: {} },
      execute: vi.fn(execute),
    }) as unknown as AgentTool<TSchema>;
  return {
    listDevices: tool("list_devices", async () => ({ content: [{ type: "text", text: "Devices: r1" }], details: null })),
    removeItems: tool("remove_items", async () => rejectedResult("User rejected the topology change.")),
  };
}

/** A stand-in for window.api.claude: records what the agent sends and lets
 *  the test play SDK frames back, shaped like the real CLI's output. */
export function fakeClaudeApi(resumed = false) {
  const sent: Array<{ uuid: string; content: Array<{ type: string; text?: string }> }> = [];
  const toolResults: unknown[] = [];
  let onEvent: (key: string, m: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  let onClosed: (key: string, error: string | null) => void = () => {};
  const api = {
    start: vi.fn(async () => ({ resumed })),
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
    onClosed: (cb: typeof onClosed) => ((onClosed = cb), () => {}),
  };
  const frame = (m: unknown) => onEvent("chat-1", m);
  const stream = (event: unknown) => frame({ type: "stream_event", parent_tool_use_id: null, event });
  return {
    api,
    sent,
    toolResults,
    closed: (error: string | null) => onClosed("chat-1", error),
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

/** A stand-in for window.api.codex: records what the agent sends and lets the
 *  test play app-server notifications back, shaped like a real Codex 0.170
 *  session's. */
export function fakeCodexApi(resumed = false) {
  const sent: Array<{ id: string; input: Array<{ type: string; text?: string; url?: string }> }> = [];
  const toolResults: Array<{ callId: string; result: unknown }> = [];
  let onEvent: (key: string, method: string, params: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  let onThreadReset: (key: string) => void = () => {};
  let onClosed: (key: string, error: string | null) => void = () => {};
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
    onClosed: (cb: typeof onClosed) => ((onClosed = cb), () => {}),
    onReset: (cb: typeof onThreadReset) => ((onThreadReset = cb), () => {}),
  };
  const ev = (method: string, params: Record<string, unknown> = {}) =>
    onEvent("chat-1", method, { threadId: "th-1", turnId: "turn-1", ...params });
  return {
    api,
    sent,
    toolResults,
    closed: (error: string | null) => onClosed("chat-1", error),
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

/** A stand-in for window.api.antigravity: records what the agent sends and
 *  lets the test play ACP session/update notifications back, shaped like a
 *  real agy 1.5.14 session's. */
export function fakeAgyApi(resumed = false) {
  const sent: AgyContent[] = [];
  const toolResults: Array<{ callId: string; result: unknown }> = [];
  let onEvent: (key: string, kind: string, payload: unknown) => void = () => {};
  let onToolCall: (key: string, call: unknown) => void = () => {};
  let onSessionReset: (key: string) => void = () => {};
  let onClosed: (key: string, error: string | null) => void = () => {};
  const api = {
    start: vi.fn(async () => ({ resumed })),
    send: vi.fn(async (_key: string, content: AgyContent) => {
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
    onClosed: (cb: typeof onClosed) => ((onClosed = cb), () => {}),
    onReset: (cb: typeof onSessionReset) => ((onSessionReset = cb), () => {}),
  };
  const update = (u: Record<string, unknown>) => onEvent("chat-1", "update", u);
  return {
    api,
    sent,
    toolResults,
    closed: (error: string | null) => onClosed("chat-1", error),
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

/** What the lifecycle suite needs from a harness: its fake CLI, played in
 *  that CLI's own frames. */
export interface HarnessDriver {
  api: Record<"start" | "send" | "interrupt" | "configure" | "close" | "toolResult", ReturnType<typeof vi.fn>>;
  toolResults: unknown[];
  makeAgent(over?: Partial<CliAgentOptions>): CliAgent;
  /** The text of each prompt the CLI got, /compact requests left out. */
  prompts(): string[];
  /** How many times the CLI was asked to compact. */
  compactions(): number;
  /** A complete reply, up to the point where the turn could end. */
  say(text: string): void;
  /** A reply still streaming. */
  partial(text: string): void;
  /** The turn ends: normally, or because it was interrupted. */
  end(): void;
  endCut(): void;
  toolCall(id: string, name: string, args: Record<string, unknown>): void;
  closed(error: string | null): void;
}

export interface HarnessCase {
  harness: CliHarness;
  synced: SyncedFlag;
  /** As in "<name> exited". */
  name: string;
  /** Install the fake as window.api.<harness>. */
  install(resumed?: boolean): HarnessDriver;
}

const texts = (content: Array<{ text?: string }>) => content.map((c) => c.text ?? "").join("\n");
const install = (harness: CliHarness, api: unknown) => {
  (globalThis as { window?: unknown }).window = { api: { [harness]: api } };
};
const options = (over: Partial<CliAgentOptions> = {}): CliAgentOptions => ({
  key: "chat-1",
  systemPrompt: "sys",
  tools: Object.values(fakeTools()),
  getTopology: () => topology,
  model: { id: "model-1", name: "Model 1", reasoning: true, vision: true },
  thinkingLevel: "low",
  ...over,
});

export const HARNESS_CASES: HarnessCase[] = [
  {
    harness: "claude",
    synced: "claudeSynced",
    name: "Claude Code",
    install(resumed) {
      const fake = fakeClaudeApi(resumed);
      install("claude", fake.api);
      let n = 0;
      const all = () => fake.sent.map((s) => texts(s.content));
      return {
        ...fake,
        makeAgent: (over) => new ClaudeAgent(options(over)),
        prompts: () => all().filter((t) => t !== "/compact"),
        compactions: () => all().filter((t) => t === "/compact").length,
        say: (text) => fake.textMessage(`t${++n}`, text),
        partial(text) {
          fake.stream({ type: "message_start", message: { id: `p${++n}`, model: "claude-x", usage: {} } });
          fake.stream({ type: "content_block_start", index: 0, content_block: { type: "text", text } });
        },
        end: () => fake.result([fake.sent.at(-1)!.uuid], 0.01),
        endCut: () =>
          fake.frame({
            type: "result",
            subtype: "error_during_execution",
            is_error: true,
            user_message_uuids: [fake.sent.at(-1)!.uuid],
          }),
        toolCall(id, name, args) {
          fake.toolUseMessage(id, name, args);
          fake.toolCall({ callId: `call-${id}`, name, args });
        },
      };
    },
  },
  {
    harness: "codex",
    synced: "codexSynced",
    name: "Codex",
    install(resumed) {
      const fake = fakeCodexApi(resumed);
      install("codex", fake.api);
      let n = 0;
      return {
        ...fake,
        makeAgent: (over) => new CodexAgent(options(over)),
        prompts: () => fake.sent.map((s) => texts(s.input)),
        compactions: () => fake.api.compact.mock.calls.length,
        say: (text) => fake.agentMessage(`m${++n}`, text),
        partial: (text) => fake.ev("item/started", { item: { type: "agentMessage", id: `m${++n}`, text } }),
        end: () => fake.completed(),
        endCut: () => fake.completed("interrupted"),
      };
    },
  },
  {
    harness: "antigravity",
    synced: "agySynced",
    name: "Antigravity",
    install(resumed) {
      const fake = fakeAgyApi(resumed);
      install("antigravity", fake.api);
      return {
        ...fake,
        makeAgent: (over) => new AntigravityAgent(options(over)),
        prompts: () => fake.sent.map(texts),
        compactions: () => fake.api.compact.mock.calls.length,
        partial: fake.say,
        end: () => fake.end(),
        endCut: () => fake.end("cancelled"),
      };
    },
  },
];
