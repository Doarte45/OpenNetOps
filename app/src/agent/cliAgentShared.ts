// What the CLI harness agents (ClaudeAgent, CodexAgent, AntigravityAgent)
// have in common besides the run lifecycle (cliAgentBase.ts): replaying
// display messages their model hasn't seen, empty usage, and running one of
// the renderer's AgentTools for a CLI tool call.

import type { TSchema } from "typebox";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  ImageContent,
  JsonValue,
  TextContent,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { CliToolResult, CliToolSpec } from "../types/api";
import type { SyncedFlag } from "../types/harness";
import { isRejected } from "./tools";

/** Caps on what's replayed to the model from outside its own transcript. */
const MAX_REPLAY_CHARS = 40_000;
const MAX_REPLAY_RESULT_CHARS = 2_000;

export function uuid(): string {
  return crypto.randomUUID();
}

function textOf(content: UserMessage["content"] | ToolResultMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .flatMap((c) => (c.type === "text" ? [c.text] : c.type === "image" ? ["[image]"] : []))
    .join("\n");
}

function clip(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}\n…(${s.length - max} more chars)`;
}

/** Plain-text replay of display messages the harness's model hasn't seen. */
function describeMessages(messages: AgentMessage[]): string {
  const lines: string[] = [];
  for (const m of messages as Array<UserMessage | AssistantMessage | ToolResultMessage>) {
    if (m.role === "user") {
      lines.push(`User: ${textOf(m.content)}`);
    } else if (m.role === "assistant") {
      for (const c of m.content) {
        if (c.type === "text" && c.text.trim()) lines.push(`Assistant: ${c.text}`);
        else if (c.type === "toolCall") lines.push(`Called ${c.name} ${JSON.stringify(c.arguments)}`);
      }
    } else if (m.role === "toolResult") {
      const tag = isRejected(m.details) ? "rejected" : m.isError ? "error" : "result";
      lines.push(`${m.toolName} ${tag}:\n${clip(textOf(m.content), MAX_REPLAY_RESULT_CHARS)}`);
    }
  }
  const text = lines.join("\n\n");
  // Keep the most recent end when it's too long.
  return text.length <= MAX_REPLAY_CHARS ? text : `…\n${text.slice(-MAX_REPLAY_CHARS)}`;
}

/** Quick actions (quickActions.ts) inject a "Quick action: …" user message
 *  and a run_commands call; those count as canvas activity, not conversation. */
function isQuickAction(m: AgentMessage): boolean {
  const a = m as AssistantMessage;
  return a.role === "assistant" && a.content.every((c) => c.type === "toolCall" && c.name === "run_commands");
}

/** A display message, stamped with its harness's flag once the CLI has seen it. */
export type MaybeSynced = Partial<Record<SyncedFlag, true>>;

/** Display messages after the last one the CLI has seen. */
export function unsyncedMessages(messages: AgentMessage[], flag: SyncedFlag): AgentMessage[] {
  let i = messages.length - 1;
  while (i >= 0 && !(messages[i] as MaybeSynced)[flag]) i--;
  return messages.slice(i + 1);
}

/** Messages the CLI missed, as a context block to send along. */
export function replayBlock(missed: AgentMessage[]): string {
  const tag = missed.some((m) => (m as AssistantMessage).role === "assistant" && !isQuickAction(m))
    ? "earlier_conversation"
    : "canvas_activity";
  return `<${tag}>\n${describeMessages(missed)}\n</${tag}>`;
}

/** The tools as main hands them to the CLI. */
export function toolSpecs(tools: AgentTool<TSchema>[]): CliToolSpec[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    // TypeBox schemas are JSON Schema; strip the non-enumerable bits.
    parameters: JSON.parse(JSON.stringify(t.parameters)),
  }));
}

export function emptyUsage(): AssistantMessage["usage"] {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** The strings in a JSON array (an empty list for anything else). */
export function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** A wait that finishes when `end` is called, or after `timeoutMs`. */
export function drain(timeoutMs: number): { drained: Promise<void>; end(): void } {
  let done!: () => void;
  const drained = new Promise<void>((r) => (done = r));
  const timer = setTimeout(done, timeoutMs);
  const end = () => {
    clearTimeout(timer);
    done();
  };
  return { drained, end };
}

/** What a tool call gets back when the user stopped the agent first. */
export const STOPPED_RESULT: CliToolResult = {
  content: [{ type: "text", text: "Stopped by the user." }],
  isError: true,
};

/** Runs executionMode "sequential" tools (the approval-gated ones) one at a
 *  time: a CLI may call several tools at once, and only one approval can be
 *  on screen at a time. */
export class SequentialGate {
  private tail: Promise<void> = Promise.resolve();

  /** Wait for `tool`'s turn. Resolves to the release function, or null when
   *  `signal` was aborted while waiting (the call mustn't run). */
  async enter(tool: AgentTool<TSchema> | undefined, signal: AbortSignal): Promise<(() => void) | null> {
    if (tool?.executionMode !== "sequential") return () => {};
    let release = () => {};
    const prev = this.tail;
    this.tail = new Promise<void>((r) => (release = r));
    await prev;
    if (!signal.aborted) return release;
    release();
    return null;
  }
}

/** Run `tool` for a CLI tool call. Returns what to send back to the CLI, and
 *  the pi toolResult message for the display transcript (stamped with the
 *  harness's `synced` flag); `rejected` is true when the user rejected it at
 *  the approval prompt, which ends the run as with pi. */
export async function runAgentTool(opts: {
  tool: AgentTool<TSchema> | undefined;
  toolCallId: string;
  name: string;
  args: unknown;
  signal: AbortSignal;
  synced: SyncedFlag;
}): Promise<{ result: CliToolResult; msg: ToolResultMessage; rejected: boolean }> {
  const { tool, toolCallId, name } = opts;
  let result: CliToolResult;
  let details: JsonValue | undefined = null;
  try {
    if (!tool) throw new Error(`unknown tool: ${name}`);
    const out = await tool.execute(toolCallId, opts.args as never, opts.signal);
    details = out.details;
    result = {
      content: out.content.map((c) =>
        c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: c.data, mimeType: c.mimeType },
      ),
    };
  } catch (e) {
    result = { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
  }
  const msg: ToolResultMessage & Partial<Record<typeof opts.synced, true>> = {
    role: "toolResult",
    toolCallId,
    toolName: name,
    content: result.content.map((c) =>
      c.type === "text"
        ? ({ type: "text", text: c.text } as TextContent)
        : ({ type: "image", data: c.data, mimeType: c.mimeType } as ImageContent),
    ),
    details,
    isError: !!result.isError,
    timestamp: Date.now(),
    [opts.synced]: true,
  };
  return { result, msg, rejected: isRejected(details) };
}
