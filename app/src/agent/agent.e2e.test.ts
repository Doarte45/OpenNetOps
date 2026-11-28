/**
 * The real agent (createAgent: pi's Agent, loop and openai-completions
 * provider) against a local stand-in for the sidecar's OpenAI-compatible
 * proxy. Checks what goes over the wire and how the transcript ends up, for
 * the flows the app relies on: a saved chat reopened, tool calls with
 * approval, Stop mid-stream, and recovering from a context overflow.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { SidecarClient } from "../lib/sidecar";
import { createAgent } from "./agent";
import { compactConversation, isSummaryMessage } from "./compaction";
import { describeRunError, isOverflowReply, runWithOverflowRecovery, type RunEnd } from "./runRecovery";
import { createOperationRunner } from "./operationRunner";
import type { OperationRecord } from "./operationHistoryStore";
import { repairQuickActionCalls } from "./quickActions";
import type { ApprovalDecision } from "./tools";
import { conversationOf, withSystemOf } from "./transcript";

vi.mock("../editor/topologyStore", () => ({
  genId: () => "id",
  useTopology: { getState: () => ({ filePath: null, nodes: [], links: [] }) },
}));

type Reply = (res: ServerResponse, req: IncomingMessage) => void;

interface Captured {
  body: Record<string, any>;
  headers: IncomingMessage["headers"];
}

let server: Server;
let baseUrl = "";
let replies: Reply[] = [];
let requests: Captured[] = [];

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: "gen-1",
    object: "chat.completion.chunk",
    created: 0,
    model: "test",
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`;
}
const usageChunk = `data: ${JSON.stringify({
  id: "gen-1",
  object: "chat.completion.chunk",
  created: 0,
  model: "test",
  choices: [],
  usage: { prompt_tokens: 1200, completion_tokens: 30, total_tokens: 1230 },
})}\n\n`;

function sse(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
}

const textReply =
  (text: string): Reply =>
  (res) => {
    sse(res);
    res.write(chunk({ role: "assistant", content: "" }));
    for (const part of text.match(/.{1,5}/g) ?? []) res.write(chunk({ content: part }));
    res.write(chunk({}, "stop"));
    res.write(usageChunk);
    res.end("data: [DONE]\n\n");
  };

const toolReply =
  (calls: { id: string; name: string; args: unknown }[]): Reply =>
  (res) => {
    sse(res);
    res.write(chunk({ role: "assistant", content: null }));
    calls.forEach((c, index) =>
      res.write(
        chunk({
          tool_calls: [
            { index, id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } },
          ],
        }),
      ),
    );
    res.write(chunk({}, "tool_calls"));
    res.write(usageChunk);
    res.end("data: [DONE]\n\n");
  };

/** What OpenRouter answers when the request doesn't fit the model. */
const OVERFLOW_TEXT =
  "This endpoint's maximum context length is 1000 tokens. However, you requested about 5000 tokens.";
const overflowReply: Reply = (res) => {
  res.writeHead(400, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message: OVERFLOW_TEXT, code: 400 } }));
};

/** What the sidecar answers when no OpenRouter key is set. */
const KEY_MISSING = "OpenRouter API key not set — add it in Models settings.";
const unavailableReply: Reply = (res) => {
  res.writeHead(503, { "content-type": "application/json" });
  res.end(JSON.stringify({ detail: KEY_MISSING }));
};

/** A reply in the format the summary prompt asks for. */
const SUMMARY = "## Goal\nBuild a topology\n\n## Findings\n- r1 and r2 are linked";

/** The non-streaming answer to a compaction's summary call. */
const summaryReply =
  (text: string, promptTokens = 500): Reply =>
  (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
        usage: { prompt_tokens: promptTokens, completion_tokens: 40 },
      }),
    );
  };

/** Calls `onRequest` when the request arrives and never answers. */
const stallingReply =
  (onRequest: () => void): Reply =>
  () =>
    onRequest();

/** Sends one delta and then never finishes, like a slow model. */
const hangingReply: Reply = (res) => {
  sse(res);
  res.write(chunk({ role: "assistant", content: "Checking the" }));
};

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      requests.push({ body: JSON.parse(raw), headers: req.headers });
      const reply = replies.shift();
      if (!reply) {
        res.writeHead(500).end("no scripted reply");
        return;
      }
      reply(res, req);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const sidecar = () => ({ chatBaseUrl: baseUrl, authToken: "sidecar-token" }) as SidecarClient;

function setup(
  script: Reply[],
  decision: ApprovalDecision = "approve",
  onApproval: () => void = () => {},
) {
  replies = script;
  requests = [];
  const executed: unknown[] = [];
  const approvals: unknown[] = [];
  const agent = createAgent({
    sidecar: sidecar(),
    getTopology: () => ({
      devices: [{ name: "sim1", vendor: "fake", mgmt_ip: "", tags: [] }],
      links: [],
      selected_devices: [],
    }),
    requestApproval: async (req) => {
      approvals.push(req);
      return decision;
    },
    model: { id: "test/model", name: "Test", reasoning: false, vision: true },
    runner: createOperationRunner({
      sidecar: {
        execute: async (batches) => {
          executed.push(batches);
          return { batches: [] };
        },
      },
      requestApproval: async (req) => {
        approvals.push(req);
        onApproval();
        return decision;
      },
      requestUnlock: async () => true,
      isVaultUnlocked: () => true,
      getDevices: () => [{ name: "sim1", vendor: "fake" }],
      getDocument: () => ({ filePath: null, loadSeq: 0 }),
      setRuntimeStatus: () => {},
      recordOperation: (input) => ({ ...input, id: "x", status: "ok" }) as OperationRecord,
    }),
  });
  return { agent, executed, approvals };
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** A chat as 0.84 saved it to chats.json: no system message, an image
 *  attachment, a finished agent turn, and a quick action (whose synthetic
 *  messages have no timestamp, usage or stopReason). */
const savedChat = [
  {
    role: "user",
    content: [
      { type: "text", text: "Build this topology" },
      { type: "image", data: PNG, mimeType: "image/png" },
    ],
    timestamp: 1_700_000_000_000,
  },
  {
    role: "assistant",
    content: [{ type: "text", text: "Done: r1 and r2 are linked." }],
    api: "openai-completions",
    provider: "openrouter",
    model: "test/model",
    usage: {
      input: 900,
      output: 20,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 920,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 1_700_000_001_000,
  },
  { role: "user", content: [{ type: "text", text: "Quick action: Show version on sim1" }] },
  {
    role: "assistant",
    content: [
      {
        type: "toolCall",
        id: "quick_abc_1",
        name: "run_commands",
        arguments: { batches: [{ device: "sim1", mode: "show", commands: ["show version"] }] },
      },
    ],
  },
  {
    role: "toolResult",
    toolCallId: "quick_abc_1",
    toolName: "run_commands",
    content: [{ type: "text", text: "sim1: FakeOS 1.0" }],
    details: [],
    isError: false,
  },
];

const roles = (body: Record<string, any>) => body.messages.map((m: { role: string }) => m.role);
const systemish = (role: string) => role === "system" || role === "developer";

describe("createAgent end to end (openai-completions)", () => {
  it("reopens a saved chat with the current system prompt and sends all of it", async () => {
    const { agent } = setup([textReply("Still on FakeOS 1.0.")]);
    agent.state.messages = withSystemOf(agent.state.messages, repairQuickActionCalls(savedChat)) as any;
    await agent.prompt("What version was that?");

    expect(requests).toHaveLength(1);
    const { body, headers } = requests[0];
    expect(headers.authorization).toBe("Bearer sidecar-token");
    expect(body.stream).toBe(true);
    // Exactly one prompt, first, and it is the app's.
    const sys = body.messages.filter((m: { role: string }) => systemish(m.role));
    expect(sys).toHaveLength(1);
    expect(systemish(body.messages[0].role)).toBe(true);
    expect(JSON.stringify(sys[0].content)).toContain("OpenNetOps");
    expect(roles(body).slice(1)).toEqual(["user", "assistant", "user", "assistant", "tool", "user"]);
    // The image goes out as an image part, the quick action as a paired call.
    expect(JSON.stringify(body.messages[1].content)).toContain(`data:image/png;base64,${PNG}`);
    expect(body.messages[4].tool_calls[0]).toMatchObject({ id: "quick_abc_1", function: { name: "run_commands" } });
    expect(body.messages[5]).toMatchObject({ role: "tool", tool_call_id: "quick_abc_1" });
    // Every app tool is declared, with its JSON Schema.
    const toolNames = body.tools.map((t: any) => t.function.name);
    expect(toolNames).toEqual(expect.arrayContaining(["run_commands", "list_devices", "check_state"]));
    const runCommands = body.tools.find((t: any) => t.function.name === "run_commands");
    expect(runCommands.function.parameters.properties.batches.type).toBe("array");

    const conversation = conversationOf(agent.state.messages);
    expect(conversation).toHaveLength(savedChat.length + 2);
    const reply = conversation.at(-1) as any;
    expect(reply).toMatchObject({ role: "assistant", stopReason: "stop" });
    expect(reply.content).toEqual([{ type: "text", text: "Still on FakeOS 1.0." }]);
    expect(reply.usage.input + reply.usage.output).toBeGreaterThan(0);
  });

  it("runs an approved config batch and gives the model the result", async () => {
    const { agent, executed, approvals } = setup([
      toolReply([
        { id: "call_1", name: "run_commands", args: { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] } },
      ]),
      textReply("Hostname set."),
    ]);
    await agent.prompt("rename sim1 to x");
    expect(approvals).toHaveLength(1);
    expect(executed).toHaveLength(1);
    expect(requests).toHaveLength(2);
    expect(requests[1].body.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    const result = conversationOf(agent.state.messages).find((m: any) => m.role === "toolResult") as any;
    expect(result).toMatchObject({ toolName: "run_commands", isError: false });
  });

  it("ends the run on a rejection, even beside another call", async () => {
    const { agent, executed } = setup(
      [
        toolReply([
          { id: "call_1", name: "list_devices", args: {} },
          { id: "call_2", name: "run_commands", args: { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] } },
        ]),
        textReply("Let me try again."),
      ],
      "reject",
    );
    await agent.prompt("rename sim1 to x");
    expect(requests).toHaveLength(1);
    expect(executed).toHaveLength(0);
    const last = agent.state.messages.at(-1) as any;
    expect(last).toMatchObject({ role: "toolResult", details: { rejected: true } });
  });

  it("stops mid-stream on abort without another request", async () => {
    const { agent } = setup([hangingReply, textReply("never sent")]);
    const unsubscribe = agent.subscribe((e) => {
      if (e.type === "message_update") agent.abort();
    });
    await agent.prompt("check everything").catch(() => {});
    unsubscribe();
    expect(requests).toHaveLength(1);
    expect(agent.state.isStreaming).toBe(false);
    const last = agent.state.messages.at(-1) as any;
    expect(last).toMatchObject({ role: "assistant", stopReason: "aborted" });
  });

  it("Stop while an approval is up runs nothing and sends nothing more", async () => {
    let stop = () => {};
    const { agent, executed } = setup(
      [
        toolReply([
          { id: "call_1", name: "run_commands", args: { batches: [{ device: "sim1", mode: "config", commands: ["hostname x"] }] } },
          { id: "call_2", name: "list_devices", args: {} },
        ]),
        textReply("never sent"),
      ],
      // The app settles the open approval as a rejection when Stop is hit.
      "reject",
      () => stop(),
    );
    stop = () => agent.abort();
    await agent.prompt("rename sim1 to x").catch(() => {});
    expect(executed).toHaveLength(0);
    expect(requests).toHaveLength(1);
    const results = conversationOf(agent.state.messages).filter((m: any) => m.role === "toolResult") as any[];
    // pi 1.6+: every call in the batch gets a result, so the saved chat has
    // no dangling tool call.
    expect(results.map((r) => r.toolCallId).sort()).toEqual(["call_1", "call_2"]);
    expect(agent.state.isStreaming).toBe(false);
  });
});

/** ChatPanel's send(), minus React: the run with its one compact-and-retry
 *  after an overflow (compactTranscript there; compactConversation here),
 *  and a Stop that aborts both the compaction and the run. */
function chatSend(agent: ReturnType<typeof setup>["agent"]) {
  let aborted = false;
  let compaction: AbortController | null = null;
  const stop = () => {
    aborted = true;
    compaction?.abort();
    agent.abort();
  };
  const send = (text: string): Promise<RunEnd> =>
    runWithOverflowRecovery(() => agent.prompt(text), {
      messages: () => agent.state.messages,
      compact: async (transcript) => {
        compaction = new AbortController();
        try {
          const outcome = await compactConversation(
            sidecar(),
            transcript,
            agent.state.model.contextWindow,
            compaction.signal,
          );
          if (compaction.signal.aborted) return "stopped";
          if (!outcome.ok) return "unchanged";
          agent.state.messages = withSystemOf(agent.state.messages, outcome.messages) as any;
          return "compacted";
        } finally {
          compaction = null;
        }
      },
      continueRun: () => agent.continue(),
      hasQueuedMessages: () => agent.hasQueuedMessages(),
      stopped: () => aborted,
    });
  return { send, stop };
}

/** An earlier exchange, so there is something older than the latest one to
 *  summarize. */
const earlier = savedChat.slice(0, 2);
const isStreamed = (c: Captured) => c.body.stream === true;
const errorReplies = (agent: ReturnType<typeof setup>["agent"]) =>
  conversationOf(agent.state.messages).filter((m: any) => m.stopReason === "error");

describe("context overflow recovery (end to end)", () => {
  it("compacts and retries once, without the failed reply", async () => {
    const { agent } = setup([overflowReply, summaryReply(SUMMARY), textReply("Up to date.")]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const { send } = chatSend(agent);

    expect(await send("What changed?")).toEqual({ kind: "done" });

    expect(requests.map(isStreamed)).toEqual([true, false, true]);
    // The summary call is the sidecar one-shot, on the conversation before
    // the failed request.
    expect(requests[1].body.messages[1].content).toContain("Build this topology");
    // The retry carries the prompt, the summary and the new user message,
    // and nothing of the failed reply.
    const retry = requests[2].body;
    expect(systemish(retry.messages[0].role)).toBe(true);
    expect(roles(retry).slice(1)).toEqual(["user", "user"]);
    expect(JSON.stringify(retry.messages[1].content)).toContain("Build a topology");
    expect(JSON.stringify(retry.messages[2].content)).toContain("What changed?");

    const conversation = conversationOf(agent.state.messages) as any[];
    expect(isSummaryMessage(conversation[0])).toBe(true);
    expect(conversation.map((m) => m.role)).toEqual(["user", "user", "assistant"]);
    expect(conversation.at(-1)).toMatchObject({ stopReason: "stop" });
    expect(errorReplies(agent)).toHaveLength(0);
  });

  it("recovers an overflow in the middle of a tool-call chain", async () => {
    const { agent } = setup([
      toolReply([{ id: "call_1", name: "list_devices", args: {} }]),
      overflowReply,
      summaryReply(SUMMARY),
      textReply("sim1 is the only device."),
    ]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const { send } = chatSend(agent);

    expect(await send("Which devices?")).toEqual({ kind: "done" });

    expect(requests.map(isStreamed)).toEqual([true, true, false, true]);
    // The run picks up after the tool result; the latest exchange is whole.
    const retry = requests[3].body;
    expect(roles(retry).slice(1)).toEqual(["user", "user", "assistant", "tool"]);
    const conversation = conversationOf(agent.state.messages) as any[];
    expect(conversation.map((m) => m.role)).toEqual(["user", "user", "assistant", "toolResult", "assistant"]);
    expect(errorReplies(agent)).toHaveLength(0);
  });

  it("stops with the error when there is nothing older to compact", async () => {
    const { agent } = setup([overflowReply, textReply("never sent")]);
    const { send } = chatSend(agent);

    expect(await send("A very long paste")).toEqual({ kind: "error", overflow: true });

    // No summary call, no retry.
    expect(requests).toHaveLength(1);
    const last = agent.state.messages.at(-1) as any;
    expect(isOverflowReply(last)).toBe(true);
    expect(describeRunError(last)).toBe(`${OVERFLOW_TEXT} (HTTP 400)`);
  });

  it("stops with the error when the summary model dropped the prompt", async () => {
    // GPT-5.4-mini's failure: HTTP 200, 8 prompt tokens billed for a huge
    // request, and a well-formed-looking reply that summarizes nothing.
    const { agent } = setup([overflowReply, summaryReply(SUMMARY, 8), textReply("never sent")]);
    const huge = [
      { role: "user", content: [{ type: "text", text: "show run\n" + "x".repeat(60_000) }], timestamp: 1 },
      { ...savedChat[1], content: [{ type: "text", text: "Read it." }] },
    ];
    agent.state.messages = withSystemOf(agent.state.messages, huge) as any;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { send } = chatSend(agent);

    expect(await send("What changed?")).toEqual({ kind: "error", overflow: true });
    warn.mockRestore();

    // Overflow, the summary call, and no retry.
    expect(requests.map(isStreamed)).toEqual([true, false]);
    expect(requests[1].body.model).toBe("openai/gpt-6-luna");
    expect(requests[1].body.reasoning).toEqual({ effort: "none" });
    // The history is untouched and the overflow stays as the shown error.
    const conversation = conversationOf(agent.state.messages) as any[];
    expect(conversation.some(isSummaryMessage)).toBe(false);
    expect(conversation.slice(0, 2)).toEqual(huge);
    expect(errorReplies(agent)).toHaveLength(1);
    expect(isOverflowReply(conversation.at(-1))).toBe(true);
  });

  it("doesn't retry a second time when the retry overflows too", async () => {
    const { agent } = setup([overflowReply, summaryReply(SUMMARY), overflowReply, textReply("never sent")]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const { send } = chatSend(agent);

    expect(await send("What changed?")).toEqual({ kind: "error", overflow: true });

    expect(requests.map(isStreamed)).toEqual([true, false, true]);
    // Only the second failure remains, after the compacted conversation.
    expect(errorReplies(agent)).toHaveLength(1);
    expect(isOverflowReply(agent.state.messages.at(-1))).toBe(true);
    expect(isSummaryMessage(conversationOf(agent.state.messages)[0])).toBe(true);
  });

  it("Stop during the recovery compaction ends everything", async () => {
    let stop = () => {};
    const { agent } = setup([overflowReply, stallingReply(() => stop()), textReply("never sent")]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const chat = chatSend(agent);
    stop = chat.stop;

    expect(await chat.send("What changed?")).toEqual({ kind: "stopped" });

    expect(requests.map(isStreamed)).toEqual([true, false]);
    // Nothing was compacted; the failed reply stays as the record.
    const conversation = conversationOf(agent.state.messages) as any[];
    expect(conversation.some(isSummaryMessage)).toBe(false);
    expect(isOverflowReply(conversation.at(-1))).toBe(true);
    expect(agent.state.isStreaming).toBe(false);
  });

  it("Stop during the retry ends the run with no further retry", async () => {
    const { agent } = setup([overflowReply, summaryReply(SUMMARY), hangingReply, textReply("never sent")]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const chat = chatSend(agent);
    const unsubscribe = agent.subscribe((e) => {
      if (e.type === "message_update") chat.stop();
    });

    expect(await chat.send("What changed?")).toEqual({ kind: "stopped" });
    unsubscribe();

    expect(requests.map(isStreamed)).toEqual([true, false, true]);
    expect(agent.state.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "aborted" });
    expect(errorReplies(agent)).toHaveLength(0);
  });

  it("shows a non-overflow error (no key: 503) without retrying", async () => {
    const { agent } = setup([unavailableReply, textReply("never sent")]);
    agent.state.messages = withSystemOf(agent.state.messages, earlier) as any;
    const { send } = chatSend(agent);

    expect(await send("Hello")).toEqual({ kind: "error", overflow: false });

    expect(requests).toHaveLength(1);
    const last = agent.state.messages.at(-1) as any;
    expect(last).toMatchObject({ role: "assistant", stopReason: "error" });
    expect(isOverflowReply(last)).toBe(false);
    // The sidecar's message, not its JSON.
    expect(describeRunError(last)).toBe(`${KEY_MISSING} (HTTP 503)`);
  });

  it("a plain Stop is not an error", async () => {
    const { agent } = setup([hangingReply, textReply("never sent")]);
    const chat = chatSend(agent);
    const unsubscribe = agent.subscribe((e) => {
      if (e.type === "message_update") chat.stop();
    });

    expect(await chat.send("check everything")).toEqual({ kind: "stopped" });
    unsubscribe();

    expect(requests).toHaveLength(1);
    expect(errorReplies(agent)).toHaveLength(0);
  });
});
