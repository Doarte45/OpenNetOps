/**
 * The CLI harnesses (Claude Code here; Codex and Antigravity share the same
 * tool list from createAgent) run command Batches through the app's
 * Operation runner, exactly like the pi harness: Vault, Approval, sidecar and
 * the audit record all happen there, not in the harness.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgent, harnessOfAgent } from "./agent";
import { createOperationRunner, DECLINED_UNLOCK_TEXT, type OperationRunnerPorts } from "./operationRunner";
import { deriveStatus, type OperationRecord } from "./operationHistoryStore";
import { findQuickAction, runQuickAction } from "./quickActions";
import type { SidecarClient } from "../lib/sidecar";
import type { TopologyView } from "./tools";
import { loose } from "./looseMessage";

vi.mock("../editor/topologyStore", () => ({
  genId: () => "id",
  useTopology: { getState: () => ({ filePath: null, nodes: [], links: [] }) },
}));

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Minimal window.api.claude: captures what the agent sends back and lets the
 *  test play Claude Code's frames and MCP tool calls. */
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
  const stream = (event: unknown) =>
    onEvent("chat-1", { type: "stream_event", parent_tool_use_id: null, event });
  return {
    api,
    sent,
    toolResults,
    runCommands(id: string, args: unknown) {
      stream({ type: "message_start", message: { id: `msg-${id}`, model: "claude-x", usage: { input_tokens: 1 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name: "mcp__opennetops__run_commands" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(args) } });
      stream({ type: "content_block_stop", index: 0 });
      stream({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } });
      stream({ type: "message_stop" });
      onToolCall("chat-1", { callId: `call-${id}`, name: "run_commands", args });
    },
    finish(text: string) {
      stream({ type: "message_start", message: { id: "msg-end", model: "claude-x", usage: { input_tokens: 1 } } });
      stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
      stream({ type: "content_block_stop", index: 0 });
      stream({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } });
      stream({ type: "message_stop" });
      onEvent("chat-1", {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "",
        user_message_uuids: sent.map((s) => s.uuid),
        total_cost_usd: 0,
        modelUsage: {},
      });
    },
  };
}

const topology: TopologyView = {
  devices: [{ name: "R1", vendor: "vyos", mgmt_ip: "10.0.0.1", tags: [] }],
  links: [],
  selected_devices: [],
};

function setup(over: Partial<OperationRunnerPorts> = {}) {
  const records: OperationRecord[] = [];
  const execute = vi.fn(async (batches: { device: string; mode: "show" | "config"; commands: string[] }[]) => ({
    batches: batches.map((b) => ({
      device: b.device,
      mode: b.mode,
      ok: true,
      error: null,
      results: b.commands.map((command) => ({ command, output: `out:${command}`, truncated: false, duration_ms: 1 })),
    })),
  }));
  const ports: OperationRunnerPorts = {
    sidecar: { execute: execute as unknown as OperationRunnerPorts["sidecar"]["execute"] },
    requestApproval: vi.fn(async () => "approve" as const),
    requestUnlock: vi.fn(async () => true),
    isVaultUnlocked: () => false,
    getDevices: () => [{ name: "R1", vendor: "vyos" }],
    getDocument: () => ({ filePath: "/labs/a.onops", loadSeq: 0 }),
    setRuntimeStatus: () => {},
    recordOperation: (input) => {
      const r = { ...input, id: `op${records.length}`, status: deriveStatus(input) } as OperationRecord;
      records.push(r);
      return r;
    },
    ...over,
  };
  const runner = createOperationRunner(ports);
  const agent = createAgent({
    harness: "claude",
    sessionId: "chat-1",
    sidecar: { chatBaseUrl: "http://localhost/v1", authToken: "t" } as SidecarClient,
    runner,
    getTopology: () => topology,
    requestApproval: async () => "approve",
    getRequestContext: () => "configure R1",
  });
  return { agent, ports, execute, records, runner };
}

const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }], timestamp: Date.now() });

describe("Claude harness and the Operation runner", () => {
  let fake: ReturnType<typeof fakeClaudeApi>;
  beforeEach(() => {
    fake = fakeClaudeApi();
    (globalThis as { window?: unknown }).window = { api: { harness: "claude", claude: fake.api } };
  });
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("runs Claude's run_commands through the runner: Vault, Approval, sidecar, audit record", async () => {
    const { agent, ports, execute, records } = setup();
    expect(harnessOfAgent(agent)).toBe("claude");
    const done = agent.prompt(user("configure R1") as never);
    await flush();
    fake.runCommands("t1", { batches: [{ device: "R1", mode: "config", commands: ["set system host-name x"] }] });
    await flush();
    await flush();

    expect(ports.requestUnlock).toHaveBeenCalledOnce();
    expect(ports.requestApproval).toHaveBeenCalledWith(expect.objectContaining({ kind: "commands" }));
    expect(execute).toHaveBeenCalledOnce();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      source: "agent",
      request: "configure R1",
      topologyPath: "/labs/a.onops",
      approval: "approved",
      status: "ok",
    });
    expect(JSON.stringify(fake.toolResults[0])).toContain("out:set system host-name x");

    fake.finish("Done.");
    await done;
    const result = loose(agent.state.messages.find((m) => m.role === "toolResult"));
    expect(result).toMatchObject({ toolName: "run_commands", isError: false });
  });

  it("ends the Claude run when the runner reports a rejected Approval", async () => {
    const { agent, execute, records } = setup({ requestApproval: vi.fn(async () => "reject" as const) });
    const done = agent.prompt(user("configure R1") as never);
    await flush();
    fake.runCommands("t1", { batches: [{ device: "R1", mode: "config", commands: ["set x"] }] });
    await done;

    expect(execute).not.toHaveBeenCalled();
    expect(records[0]).toMatchObject({ approval: "rejected", status: "rejected", batches: null });
    expect(fake.api.interrupt).toHaveBeenCalledOnce();
    expect(agent.state.messages.at(-1)).toMatchObject({ role: "toolResult", details: { rejected: true } });
  });

  it("tells Claude nothing ran when the Vault stays locked, and records nothing", async () => {
    const { agent, execute, records } = setup({ requestUnlock: vi.fn(async () => false) });
    void agent.prompt(user("show R1") as never);
    await flush();
    fake.runCommands("t1", { batches: [{ device: "R1", mode: "show", commands: ["show version"] }] });
    await flush();
    await flush();

    expect(execute).not.toHaveBeenCalled();
    expect(records).toHaveLength(0);
    expect(JSON.stringify(fake.toolResults[0])).toContain(DECLINED_UNLOCK_TEXT);
  });

  it("runs a Quick action on a Claude thread through the runner and replays it to Claude", async () => {
    const { agent, runner, records } = setup();
    const action = findQuickAction("vyos", "show_version")!;
    expect(await runQuickAction(agent, runner, action, "R1")).toBe(true);
    expect(records[0]).toMatchObject({ source: "quick_action", status: "ok" });

    void agent.prompt(user("anything odd?") as never);
    await flush();
    const text = fake.sent[0]!.content.map((c) => c.text).join("\n");
    expect(text).toContain("<canvas_activity>");
    expect(text).toContain("Quick action: Show version on R1");
    expect(text).toContain("out:show version");
  });
});
