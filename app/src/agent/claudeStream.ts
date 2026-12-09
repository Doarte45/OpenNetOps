// Claude Code's stream, as pi messages: Anthropic stream events build the
// live assistant message (ClaudeStream), MCP tool calls are matched to the
// tool_use block they came from, and per-token billing is flagged.

import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, JsonObject, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
import { at, numAt, objAt, strAt, type Params } from "../lib/wire";
import { emptyUsage, uuid } from "./cliAgentShared";

const TOOL_PREFIX = "mcp__opennetops__";

/** Set on an assistant message whose cost was billed per token (Claude Code
 *  using an API key). Signed in with a Claude plan, usage is covered by the
 *  subscription and no cost is recorded; see claudeBilledCost. */
export type ClaudeBilled<T> = T & { claudeBilled?: true };

/** Spend of a Claude thread: only turns billed to an API key count. Messages
 *  saved before this rule carry Claude Code's notional estimate, unflagged,
 *  so they don't count either. */
export function claudeBilledCost(messages: unknown[]): number {
  let total = 0;
  for (const m of messages as Array<ClaudeBilled<{ role?: string; usage?: { cost?: { total?: unknown } } }>>) {
    if (m?.role !== "assistant" || !m.claudeBilled) continue;
    const c = m.usage?.cost?.total;
    if (typeof c === "number" && Number.isFinite(c)) total += c;
  }
  return total;
}

/** Claude Code's session total as of this reply's result, saved on the
 *  Thread so a reopened Thread knows what is already accounted for. */
type CostStamped<T> = T & { claudeCostTotal?: number };

/** The session total stamped on the latest reply, if any reply has one. */
export function lastSessionCostTotal(messages: AgentMessage[]): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const t = (messages[i] as CostStamped<AgentMessage>).claudeCostTotal;
    if (typeof t === "number") return t;
  }
  return null;
}

/** Book Claude Code's session cost to the last reply. total_cost_usd is the
 *  session's running total, plan turns' estimates included, and a resumed
 *  session continues the total its transcript saved (or starts over at zero
 *  when it saved none). So a reply's spend is the rise over `prevTotal`, the
 *  total last seen; a drop means the count started over. `prevTotal` null
 *  means unknown (a Thread saved before totals were stamped): nothing is
 *  booked, as the rise could be plan-era spend. On a plan (`billed` false)
 *  nothing is booked either. Returns the total to compare the next result to. */
export function bookSessionCost(
  messages: AgentMessage[],
  totalCost: unknown,
  billed: boolean,
  prevTotal: number | null,
): number | null {
  const last = [...messages].reverse().find((x) => (x as AssistantMessage).role === "assistant") as
    | CostStamped<ClaudeBilled<AssistantMessage>>
    | undefined;
  // Crash and startup-error results may carry a zeroed total; skip them.
  if (!last || typeof totalCost !== "number" || !(totalCost > 0)) return prevTotal;
  last.claudeCostTotal = totalCost;
  if (prevTotal === null) return totalCost;
  const delta = totalCost >= prevTotal ? totalCost - prevTotal : totalCost;
  if (billed && delta > 0) {
    last.usage.cost.total += delta;
    last.claudeBilled = true;
  }
  return totalCost;
}

/** The subset of a tool_use block we track while it streams in. */
interface StreamingToolCall extends ToolCall {
  partialJson?: string;
}

function setUsage(target: AssistantMessage["usage"], u: Record<string, unknown> | undefined): void {
  if (!u) return;
  const n = (v: unknown) => (typeof v === "number" ? v : undefined);
  target.input = n(u.input_tokens) ?? target.input;
  target.output = n(u.output_tokens) ?? target.output;
  target.cacheRead = n(u.cache_read_input_tokens) ?? target.cacheRead;
  target.cacheWrite = n(u.cache_creation_input_tokens) ?? target.cacheWrite;
  target.totalTokens = target.input + target.output + target.cacheRead + target.cacheWrite;
}

function stopReason(raw: unknown): AssistantMessage["stopReason"] {
  if (raw === "tool_use") return "toolUse";
  if (raw === "max_tokens") return "length";
  return "stop";
}

/** JSON with object keys sorted, so equal arguments compare equal whatever
 *  order the model and the MCP schema parser put the keys in. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val) =>
    val && typeof val === "object" && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : val,
  );
}

function toolName(raw: string): string {
  return raw.startsWith(TOOL_PREFIX) ? raw.slice(TOOL_PREFIX.length) : raw;
}

/** The id of the tool_use block this MCP call came from. MCP calls don't
 *  carry it, so match on name + arguments among blocks not yet claimed. */
export function claimToolCallId(
  messages: AgentMessage[],
  streaming: AgentMessage | undefined,
  used: Set<string>,
  name: string,
  args: unknown,
): string {
  const candidates: ToolCall[] = [];
  const scan = (m: AgentMessage | undefined) => {
    if ((m as AssistantMessage | undefined)?.role !== "assistant") return;
    for (const c of (m as AssistantMessage).content) {
      // Quick-action blocks carry no `id` (they use toolCallId) and aren't
      // Claude's: only its own tool_use blocks can be claimed.
      if (c.type === "toolCall" && typeof c.id === "string" && c.name === name && !used.has(c.id)) {
        candidates.push(c);
      }
    }
  };
  for (const m of messages.slice(-4)) scan(m);
  scan(streaming);
  const argsJson = stableJson(args);
  const hit = candidates.find((c) => stableJson(c.arguments) === argsJson) ?? candidates[0];
  const id = hit?.id ?? `claude-${uuid()}`;
  used.add(id);
  return id;
}

/** The agent a ClaudeStream builds messages for. */
export interface StreamHost {
  readonly state: { streamingMessage?: AgentMessage; model: { id: string } };
  emit(e: AgentEvent): void;
  /** Append a finished assistant message to the transcript. */
  commit(msg: AssistantMessage): void;
}

/** Builds the live assistant message from Anthropic stream events. */
export class ClaudeStream {
  /** Content blocks keyed by stream content index, for the live message. */
  private blocks = new Map<number, AssistantMessage["content"][number]>();
  /** Ids of messages built from stream events (not to be committed whole). */
  readonly streamedIds = new Set<string>();

  constructor(private readonly host: StreamHost) {}

  /** Apply one Anthropic stream event (a stream_event frame). */
  onEvent(e: Params): void {
    switch (e.type) {
      case "message_start": {
        const msg: AssistantMessage = {
          role: "assistant",
          content: [],
          api: "anthropic-messages",
          provider: "anthropic",
          model: strAt(e, "message", "model") ?? this.host.state.model.id,
          usage: emptyUsage(),
          stopReason: "stop",
          timestamp: Date.now(),
        };
        setUsage(msg.usage, objAt(e, "message", "usage"));
        const id = strAt(e, "message", "id");
        if (id) this.streamedIds.add(id);
        this.blocks.clear();
        this.host.state.streamingMessage = msg;
        this.host.emit({ type: "turn_start" });
        this.host.emit({ type: "message_start", message: msg });
        break;
      }
      case "content_block_start": {
        const msg = this.host.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        const b = objAt(e, "content_block") ?? {};
        let block: AssistantMessage["content"][number] | null = null;
        if (b.type === "text") block = { type: "text", text: strAt(b, "text") ?? "" } satisfies TextContent;
        else if (b.type === "thinking") {
          block = { type: "thinking", thinking: strAt(b, "thinking") ?? "" } satisfies ThinkingContent;
        } else if (b.type === "redacted_thinking") block = { type: "thinking", thinking: "", redacted: true };
        else if (b.type === "tool_use") {
          const call: StreamingToolCall = {
            type: "toolCall",
            id: strAt(b, "id") ?? "",
            name: toolName(strAt(b, "name") ?? ""),
            arguments: {},
            partialJson: "",
          };
          block = call;
        }
        if (!block) return;
        this.blocks.set(numAt(e, "index") ?? -1, block);
        msg.content.push(block);
        this.update(msg);
        break;
      }
      case "content_block_delta": {
        const block = this.blocks.get(numAt(e, "index") ?? -1);
        const d = objAt(e, "delta") ?? {};
        if (!block) return;
        if (d.type === "text_delta" && block.type === "text") block.text += strAt(d, "text") ?? "";
        else if (d.type === "thinking_delta" && block.type === "thinking") block.thinking += strAt(d, "thinking") ?? "";
        else if (d.type === "input_json_delta" && block.type === "toolCall") {
          (block as StreamingToolCall).partialJson += strAt(d, "partial_json") ?? "";
        } else return;
        this.update(this.host.state.streamingMessage as AssistantMessage);
        break;
      }
      case "content_block_stop": {
        const block = this.blocks.get(numAt(e, "index") ?? -1) as StreamingToolCall | undefined;
        if (block?.type === "toolCall") {
          try {
            block.arguments = block.partialJson ? JSON.parse(block.partialJson) : {};
          } catch {
            block.arguments = {};
          }
          delete block.partialJson;
        }
        break;
      }
      case "message_delta": {
        const msg = this.host.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        setUsage(msg.usage, objAt(e, "usage"));
        msg.stopReason = stopReason(at(e, "delta", "stop_reason"));
        break;
      }
      case "message_stop": {
        const msg = this.host.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        this.host.state.streamingMessage = undefined;
        this.host.commit(msg);
        break;
      }
    }
  }

  private update(msg: AssistantMessage): void {
    this.host.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  /** Commit an assistant message that never streamed (e.g. a synthetic
   *  API-error message). */
  commitWhole(raw: Params | undefined): void {
    if (!raw) return;
    const msg: AssistantMessage = {
      role: "assistant",
      content: [],
      api: "anthropic-messages",
      provider: "anthropic",
      model: strAt(raw, "model") ?? this.host.state.model.id,
      usage: emptyUsage(),
      stopReason: stopReason(raw.stop_reason),
      timestamp: Date.now(),
    };
    setUsage(msg.usage, objAt(raw, "usage"));
    const content = Array.isArray(raw.content) ? (raw.content as unknown[]) : [];
    for (const b of content) {
      const type = strAt(b, "type");
      if (type === "text") msg.content.push({ type: "text", text: strAt(b, "text") ?? "" });
      else if (type === "tool_use") {
        const args = (objAt(b, "input") ?? {}) as JsonObject;
        msg.content.push({ type: "toolCall", id: strAt(b, "id") ?? "", name: toolName(strAt(b, "name") ?? ""), arguments: args });
      }
    }
    const id = strAt(raw, "id");
    if (id) this.streamedIds.add(id);
    this.host.commit(msg);
  }
}
