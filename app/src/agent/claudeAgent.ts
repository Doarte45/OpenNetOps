// Renderer half of the Claude Code harness (main half: electron/claudeHarness.ts).
//
// ClaudeAgent stands in for pi's Agent: it exposes the slice of pi's API
// that ChatPanel and App use (state.messages / streamingMessage, subscribe,
// prompt, steer, continue, abort) and emits pi-shaped events and messages,
// so the chat UI, persistence, usage stats and quick actions work unchanged.
//
// Two transcripts exist side by side:
//   - the display transcript (state.messages, pi format), persisted in
//     chats.json like before;
//   - Claude Code's own transcript, persisted by the CLI under the
//     claude-workspace folder and resumed by chat id.
// Messages ClaudeAgent creates itself are stamped `claudeSynced: true`.
// Anything appended after the last stamped message (quick actions run from
// the canvas, or a whole chat started under the pi harness) hasn't been seen
// by Claude, so it's summarised into the next user message.
//
// Each user message also carries the current topology (formatTopology),
// whenever it differs from the last one sent, so the model always knows
// what's on the canvas without calling list_devices first.

import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  ImageContent,
  TextContent,
  ThinkingContent,
  ToolCall,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import type { ClaudeToolCall, ClaudeToolResult, ClaudeUserContent } from "../types/api";
import type { ModelOption, ThinkingLevel } from "./models";
import { formatTopology, isRejected, type TopologyView } from "./tools";

const TOOL_PREFIX = "mcp__opennetops__";
const DEFAULT_CONTEXT_WINDOW = 200_000;
/** Caps on what's replayed to Claude from outside its own transcript. */
const MAX_REPLAY_CHARS = 40_000;
const MAX_REPLAY_RESULT_CHARS = 2_000;
/** How long a new prompt waits for an interrupted turn to wind down. */
const DRAIN_TIMEOUT_MS = 5_000;

type Synced<T> = T & { claudeSynced?: true };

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

interface ClaudeAgentOptions {
  /** Chat session id; also the Claude Code session id. */
  key: string;
  systemPrompt: string;
  tools: AgentTool<any>[];
  getTopology: () => TopologyView;
  model: ModelOption;
  thinkingLevel: ThinkingLevel;
}

interface Run {
  resolve(): void;
  reject(e: Error): void;
  /** Uuids of user messages sent this run that no result has consumed yet. */
  pending: Set<string>;
}

/** The subset of a tool_use block we track while it streams in. */
interface StreamingToolCall extends ToolCall {
  partialJson?: string;
}

function uuid(): string {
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

/** Plain-text replay of display messages the harness's model hasn't seen
 *  (shared with codexAgent.ts). */
export function describeMessages(messages: AgentMessage[]): string {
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

export class ClaudeAgent {
  readonly harness = "claude" as const;

  /** Mirrors pi's AgentState closely enough for ChatPanel and App. */
  readonly state: {
    messages: AgentMessage[];
    streamingMessage?: AgentMessage;
    isStreaming: boolean;
    model: { id: string; name: string; contextWindow: number };
    tools: AgentTool<any>[];
    thinkingLevel: ThinkingLevel;
  };

  private readonly opts: ClaudeAgentOptions;
  private listeners = new Set<(e: AgentEvent) => void>();
  private offIpc: Array<() => void> = [];
  private started: Promise<boolean> | null = null;
  private run: Run | null = null;
  /** Messages sent while running; delivered when the run ends (continue()). */
  private queue: UserMessage[] = [];
  /** Set after Stop/rejection: drop frames until the cut-off turn's result. */
  private draining: Promise<void> | null = null;
  private endDrain: (() => void) | null = null;
  /** Last topology text sent to Claude; resent only when it changes. */
  private lastTopology: string | null = null;
  /** tool_use blocks keyed by stream content index, for the live message. */
  private blocks = new Map<number, AssistantMessage["content"][number]>();
  private streamedIds = new Set<string>();
  /** Tool results waiting for their assistant message to be committed. */
  private heldResults: ToolResultMessage[] = [];
  private usedToolCallIds = new Set<string>();
  private configured: { model: string; thinkingLevel: ThinkingLevel };
  /** A model/reasoning change made mid-run, applied once the run ends:
   *  main restarts the CLI to apply it, which would cut the turn short. */
  private configurePending = false;
  /** Uuids of user messages whose turn was cut off (Stop or rejection). Their
   *  late result frame, even after the drain timeout, is ignored. */
  private staleIds = new Set<string>();
  /** Aborted on Stop, rejection and dispose; handed to tool.execute so a
   *  gated tool whose approval resolves after Stop doesn't run (as with pi). */
  private toolAbort = new AbortController();
  /** Tail of the queue of executionMode "sequential" tools (the approval-gated
   *  ones). Claude Code may call several tools at once; only one approval can
   *  be on screen at a time. */
  private sequentialTail: Promise<void> = Promise.resolve();
  /** Where Claude Code's credential comes from, from the init frame of each
   *  turn: "none" for a claude.ai plan login, else an API key source. */
  private apiKeySource: string | null = null;
  /** Part of Claude Code's running cost total that fell on unbilled (plan)
   *  turns, so a later switch to an API key doesn't book it. */
  private unbilledCost = 0;

  constructor(opts: ClaudeAgentOptions) {
    this.opts = opts;
    this.configured = { model: opts.model.id, thinkingLevel: opts.thinkingLevel };
    this.state = {
      messages: [],
      isStreaming: false,
      model: { id: opts.model.id, name: opts.model.name, contextWindow: DEFAULT_CONTEXT_WINDOW },
      tools: opts.tools,
      thinkingLevel: opts.thinkingLevel,
    };
    const api = window.api.claude;
    this.offIpc.push(
      api.onEvent((key, m) => key === opts.key && this.onFrame(m as Record<string, any>)),
      api.onToolCall((key, call) => key === opts.key && void this.onToolCall(call)),
      api.onClosed((key, error) => key === opts.key && this.onClosed(error)),
    );
  }

  // ---------------- pi Agent surface ----------------

  subscribe(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async prompt(message: AgentMessage): Promise<void> {
    if (this.run) throw new Error("The agent is already running.");
    await this.draining;
    const resumed = await this.ensureStarted();
    const user = message as UserMessage;
    return new Promise<void>((resolve, reject) => {
      this.run = { resolve, reject, pending: new Set() };
      this.state.isStreaming = true;
      this.emit({ type: "agent_start" });
      this.deliver([user], resumed);
    });
  }

  async continue(): Promise<void> {
    if (this.queue.length === 0) return;
    const [first, ...rest] = this.queue;
    this.queue = rest;
    await this.prompt(first);
  }

  /** Queue a message typed while the agent is working. It goes in as the next
   *  prompt once the run ends; ChatPanel's send() loop calls continue(). */
  steer(message: AgentMessage): void {
    this.queue.push(message as UserMessage);
  }

  hasQueuedMessages(): boolean {
    return this.queue.length > 0;
  }

  clearAllQueues(): void {
    this.queue = [];
  }

  abort(): void {
    this.cutTurn();
    this.finishRun();
  }

  // ---------------- harness-specific ----------------

  /** Apply a model/reasoning change; takes effect from the next prompt. */
  configure(model: ModelOption, thinkingLevel: ThinkingLevel): void {
    this.state.model = { ...this.state.model, id: model.id, name: model.name };
    this.state.thinkingLevel = thinkingLevel;
    if (model.id === this.configured.model && thinkingLevel === this.configured.thinkingLevel) return;
    this.configured = { model: model.id, thinkingLevel };
    if (this.run) this.configurePending = true;
    else this.applyConfigure();
  }

  private applyConfigure(): void {
    this.configurePending = false;
    if (!this.started) return; // start() sends the current config
    void window.api.claude.configure(this.opts.key, this.configured);
    // The restart ends whatever the old process was still winding down.
    this.endDrain?.();
  }

  /** Have Claude Code compact its own context (its /compact command). The
   *  display transcript is left as is: it isn't what the model reads. */
  async compactNative(): Promise<void> {
    if (this.run) return;
    await this.draining;
    await this.ensureStarted();
    return new Promise<void>((resolve, reject) => {
      const id = uuid();
      this.run = { resolve, reject, pending: new Set([id]) };
      window.api.claude.send(this.opts.key, id, [{ type: "text", text: "/compact" }]).catch((e) => this.failRun(e));
    });
  }

  dispose(): void {
    for (const off of this.offIpc) off();
    this.offIpc = [];
    // Stop listeners first: the transcript must not be written into whatever
    // thread is active now. Then settle a run in flight, so whoever awaits
    // prompt() (ChatPanel's send loop) doesn't stay "running" forever.
    this.listeners.clear();
    this.queue = [];
    this.abortTools();
    const run = this.run;
    this.run = null;
    this.state.isStreaming = false;
    run?.resolve();
    void window.api.claude.close(this.opts.key);
  }

  // ---------------- internals ----------------

  private emit(e: AgentEvent): void {
    for (const l of this.listeners) l(e);
  }

  /** Resolves to whether Claude Code already had a transcript for this chat. */
  private ensureStarted(): Promise<boolean> {
    if (!this.started) {
      this.started = window.api.claude
        .start({
          key: this.opts.key,
          systemPrompt: this.opts.systemPrompt,
          tools: this.opts.tools.map((t) => ({
            name: t.name,
            description: t.description,
            // TypeBox schemas are JSON Schema; strip the non-enumerable bits.
            parameters: JSON.parse(JSON.stringify(t.parameters)),
          })),
          ...this.configured,
        })
        .then((r) => r.resumed)
        .catch((e) => {
          this.started = null;
          throw e;
        });
    }
    return this.started;
  }

  /** Display messages after the last one Claude has seen. */
  private unsyncedMessages(resumed: boolean): AgentMessage[] {
    const msgs = this.state.messages;
    if (!resumed && !msgs.some((m) => (m as Synced<object>).claudeSynced)) return msgs;
    let i = msgs.length - 1;
    while (i >= 0 && !(msgs[i] as Synced<object>).claudeSynced) i--;
    return msgs.slice(i + 1);
  }

  /** Context blocks prepended to the user's text: canvas activity Claude
   *  missed, and the topology when it changed. */
  private preamble(resumed: boolean): string[] {
    const blocks: string[] = [];
    const missed = this.unsyncedMessages(resumed);
    if (missed.length > 0) {
      const tag = missed.some((m) => (m as AssistantMessage).role === "assistant" && !isQuickAction(m))
        ? "earlier_conversation"
        : "canvas_activity";
      blocks.push(`<${tag}>\n${describeMessages(missed)}\n</${tag}>`);
    }
    const topology = formatTopology(this.opts.getTopology());
    if (topology !== this.lastTopology) {
      blocks.push(`<topology>\n${topology}\n</topology>`);
      this.lastTopology = topology;
    }
    return blocks;
  }

  private deliver(messages: UserMessage[], resumed: boolean): void {
    const run = this.run!;
    const topologyBefore = this.lastTopology;
    messages.forEach((user, i) => {
      const content: ClaudeUserContent = [];
      if (i === 0) for (const text of this.preamble(resumed)) content.push({ type: "text", text });
      const blocks = typeof user.content === "string" ? [{ type: "text" as const, text: user.content }] : user.content;
      for (const b of blocks) {
        if (b.type === "text" && b.text) content.push({ type: "text", text: b.text });
        else if (b.type === "image") {
          // imageAttachments.ts only accepts PNG, JPEG, WebP and GIF.
          const mediaType = b.mimeType as "image/png" | "image/jpeg" | "image/webp" | "image/gif";
          content.push({ type: "image", source: { type: "base64", media_type: mediaType, data: b.data } });
        }
      }
      (user as Synced<UserMessage>).claudeSynced = true;
      if (!user.timestamp) user.timestamp = Date.now();
      this.state.messages = [...this.state.messages, user];
      this.emit({ type: "message_start", message: user });
      this.emit({ type: "message_end", message: user });
      const id = uuid();
      run.pending.add(id);
      window.api.claude.send(this.opts.key, id, content).catch((e) => {
        // Claude never got it: leave it (and the topology) for the next
        // prompt's replay instead of marking it seen.
        delete (user as Synced<UserMessage>).claudeSynced;
        this.lastTopology = topologyBefore;
        if (this.run === run) this.failRun(e);
      });
    });
  }

  private onFrame(m: Record<string, any>): void {
    if (m.type === "result") {
      const ids: string[] = Array.isArray(m.user_message_uuids) ? m.user_message_uuids : [];
      if (ids.length > 0 && ids.every((id) => this.staleIds.has(id))) {
        for (const id of ids) this.staleIds.delete(id);
        this.endDrain?.();
        return;
      }
    }
    if (this.draining) {
      if (m.type === "result") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    // Subagent frames (Task tool) aren't part of the main transcript; this
    // harness doesn't enable subagents anyway.
    if (m.parent_tool_use_id) return;
    switch (m.type) {
      case "system":
        if (m.subtype === "init" && typeof m.apiKeySource === "string") this.apiKeySource = m.apiKeySource;
        break;
      case "stream_event":
        this.onStreamEvent(m.event);
        break;
      case "assistant":
        // Normally already built from stream events; a frame that never
        // streamed (e.g. a synthetic API-error message) is committed whole.
        if (!this.streamedIds.has(m.message?.id)) this.commitWhole(m.message);
        break;
      case "result":
        this.onResult(m);
        break;
    }
  }

  private onStreamEvent(e: Record<string, any>): void {
    switch (e.type) {
      case "message_start": {
        const msg: AssistantMessage = {
          role: "assistant",
          content: [],
          api: "anthropic-messages",
          provider: "anthropic",
          model: e.message?.model ?? this.state.model.id,
          usage: emptyUsage(),
          stopReason: "stop",
          timestamp: Date.now(),
        };
        setUsage(msg.usage, e.message?.usage);
        if (e.message?.id) this.streamedIds.add(e.message.id);
        this.blocks.clear();
        this.state.streamingMessage = msg;
        this.emit({ type: "turn_start" });
        this.emit({ type: "message_start", message: msg });
        break;
      }
      case "content_block_start": {
        const msg = this.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        const b = e.content_block ?? {};
        let block: AssistantMessage["content"][number] | null = null;
        if (b.type === "text") block = { type: "text", text: b.text ?? "" } satisfies TextContent;
        else if (b.type === "thinking") block = { type: "thinking", thinking: b.thinking ?? "" } satisfies ThinkingContent;
        else if (b.type === "redacted_thinking") block = { type: "thinking", thinking: "", redacted: true };
        else if (b.type === "tool_use") {
          block = { type: "toolCall", id: b.id, name: toolName(b.name), arguments: {}, partialJson: "" } as StreamingToolCall;
        }
        if (!block) return;
        this.blocks.set(e.index, block);
        msg.content.push(block);
        this.update(msg);
        break;
      }
      case "content_block_delta": {
        const block = this.blocks.get(e.index) as any;
        const d = e.delta ?? {};
        if (!block) return;
        if (d.type === "text_delta") block.text += d.text;
        else if (d.type === "thinking_delta") block.thinking += d.thinking;
        else if (d.type === "input_json_delta") block.partialJson += d.partial_json;
        else return;
        this.update(this.state.streamingMessage as AssistantMessage);
        break;
      }
      case "content_block_stop": {
        const block = this.blocks.get(e.index) as StreamingToolCall | undefined;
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
        const msg = this.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        setUsage(msg.usage, e.usage);
        msg.stopReason = stopReason(e.delta?.stop_reason);
        break;
      }
      case "message_stop": {
        const msg = this.state.streamingMessage as AssistantMessage | undefined;
        if (!msg) return;
        this.state.streamingMessage = undefined;
        this.commit(msg);
        break;
      }
    }
  }

  private update(msg: AssistantMessage): void {
    this.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  private commit(msg: AssistantMessage): void {
    (msg as Synced<AssistantMessage>).claudeSynced = true;
    this.state.messages = [...this.state.messages, msg];
    this.emit({ type: "message_end", message: msg });
    this.flushResults();
  }

  private commitWhole(raw: Record<string, any> | undefined): void {
    if (!raw) return;
    const msg: AssistantMessage = {
      role: "assistant",
      content: [],
      api: "anthropic-messages",
      provider: "anthropic",
      model: raw.model ?? this.state.model.id,
      usage: emptyUsage(),
      stopReason: stopReason(raw.stop_reason),
      timestamp: Date.now(),
    };
    setUsage(msg.usage, raw.usage);
    for (const b of (raw.content ?? []) as any[]) {
      if (b.type === "text") msg.content.push({ type: "text", text: b.text });
      else if (b.type === "tool_use") {
        msg.content.push({ type: "toolCall", id: b.id, name: toolName(b.name), arguments: b.input ?? {} });
      }
    }
    if (raw.id) this.streamedIds.add(raw.id);
    this.commit(msg);
  }

  /** The id of the tool_use block this MCP call came from. MCP calls don't
   *  carry it, so match on name + arguments among blocks not yet claimed. */
  private toolCallIdFor(name: string, args: unknown): string {
    const candidates: ToolCall[] = [];
    const scan = (m: AgentMessage | undefined) => {
      if ((m as AssistantMessage | undefined)?.role !== "assistant") return;
      for (const c of (m as AssistantMessage).content) {
        // Quick-action blocks carry no `id` (they use toolCallId) and aren't
        // Claude's: only its own tool_use blocks can be claimed.
        if (c.type === "toolCall" && typeof c.id === "string" && c.name === name && !this.usedToolCallIds.has(c.id)) {
          candidates.push(c);
        }
      }
    };
    for (const m of this.state.messages.slice(-4)) scan(m);
    scan(this.state.streamingMessage);
    const argsJson = stableJson(args);
    const hit = candidates.find((c) => stableJson(c.arguments) === argsJson) ?? candidates[0];
    const id = hit?.id ?? `claude-${uuid()}`;
    this.usedToolCallIds.add(id);
    return id;
  }

  private async onToolCall(call: ClaudeToolCall): Promise<void> {
    // A call that arrives after Stop or a rejection must not run: it could
    // pop an approval or touch devices after the user stopped the agent.
    if (!this.run || this.draining) {
      await window.api.claude.toolResult(this.opts.key, call.callId, {
        content: [{ type: "text", text: "Stopped by the user." }],
        isError: true,
      });
      return;
    }
    const tool = this.opts.tools.find((t) => t.name === call.name);
    const signal = this.toolAbort.signal;
    // Sequential tools wait for the one before them to finish.
    let release = () => {};
    if (tool?.executionMode === "sequential") {
      const prev = this.sequentialTail;
      this.sequentialTail = new Promise<void>((r) => (release = r));
      await prev;
      if (signal.aborted) {
        release();
        await window.api.claude.toolResult(this.opts.key, call.callId, {
          content: [{ type: "text", text: "Stopped by the user." }],
          isError: true,
        });
        return;
      }
    }
    try {
      await this.executeTool(call, tool, signal);
    } finally {
      release();
    }
  }

  private async executeTool(
    call: ClaudeToolCall,
    tool: ClaudeAgentOptions["tools"][number] | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const toolCallId = this.toolCallIdFor(call.name, call.args);
    this.emit({ type: "tool_execution_start", toolCallId, toolName: call.name, args: call.args });
    let result: ClaudeToolResult;
    let details: unknown = null;
    try {
      if (!tool) throw new Error(`unknown tool: ${call.name}`);
      const out = await tool.execute(toolCallId, call.args as never, signal);
      details = out.details;
      result = {
        content: out.content.map((c) =>
          c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: c.data, mimeType: c.mimeType },
        ),
      };
    } catch (e) {
      result = { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
    }
    const msg: Synced<ToolResultMessage> = {
      role: "toolResult",
      toolCallId,
      toolName: call.name,
      content: result.content.map((c) =>
        c.type === "text" ? ({ type: "text", text: c.text } as TextContent) : ({ type: "image", data: c.data, mimeType: c.mimeType } as ImageContent),
      ),
      details,
      isError: !!result.isError,
      timestamp: Date.now(),
      claudeSynced: true,
    };
    this.heldResults.push(msg);
    this.flushResults();
    this.emit({ type: "tool_execution_end", toolCallId, toolName: call.name, result: msg, isError: msg.isError } as AgentEvent);
    await window.api.claude.toolResult(this.opts.key, call.callId, result);
    // A rejection at the approval prompt ends the run, as with pi: the model
    // gets no turn to retry or argue.
    if (isRejected(details)) {
      this.cutTurn();
      this.finishRun();
    }
  }

  /** Append held tool results once no assistant message is mid-stream, so
   *  they always follow the message that called them. */
  private flushResults(): void {
    if (this.state.streamingMessage || this.heldResults.length === 0) return;
    const results = this.heldResults;
    this.heldResults = [];
    this.state.messages = [...this.state.messages, ...results];
    for (const r of results) {
      this.emit({ type: "message_start", message: r });
      this.emit({ type: "message_end", message: r });
    }
  }

  private onResult(m: Record<string, any>): void {
    const run = this.run!;
    const consumed: string[] = m.user_message_uuids ?? [run.pending.values().next().value];
    for (const id of consumed) run.pending.delete(id);

    // total_cost_usd and modelUsage are running totals for the session, so
    // book the part not already on the transcript to this run's last reply.
    const booked = this.state.messages.reduce((sum, msg) => {
      const a = msg as Synced<AssistantMessage>;
      return a.role === "assistant" && a.claudeSynced ? sum + (a.usage?.cost?.total ?? 0) : sum;
    }, 0);
    const last = [...this.state.messages].reverse().find((x) => (x as AssistantMessage).role === "assistant") as
      | AssistantMessage
      | undefined;
    if (last && typeof m.total_cost_usd === "number") {
      const delta = Math.max(0, m.total_cost_usd - booked - this.unbilledCost);
      // Only an API key is billed per token; on a Claude plan the figure is
      // Claude Code's notional estimate, not money spent.
      if (this.apiKeySource && this.apiKeySource !== "none") {
        last.usage.cost.total += delta;
        (last as ClaudeBilled<AssistantMessage>).claudeBilled = true;
      } else {
        this.unbilledCost += delta;
      }
    }
    const windows = Object.values((m.modelUsage ?? {}) as Record<string, { contextWindow?: number }>);
    const window = windows.find((u) => typeof u.contextWindow === "number")?.contextWindow;
    if (window) this.state.model = { ...this.state.model, contextWindow: window };

    if (m.is_error && m.subtype !== "success") {
      const detail = Array.isArray(m.errors) && m.errors.length ? m.errors.join("; ") : m.subtype;
      this.failRun(new Error(`Claude Code: ${detail}`));
      return;
    }
    if (m.is_error) {
      this.failRun(new Error(m.result || "Claude Code returned an error."));
      return;
    }
    if (run.pending.size === 0) this.finishRun();
  }

  private onClosed(error: string | null): void {
    // main restarts the CLI on the next send; resume picks the transcript up.
    this.started = null;
    this.endDrain?.();
    if (this.run) this.failRun(new Error(error ? `Claude Code exited: ${error}` : "Claude Code exited."));
  }

  /** Stop the in-flight turn and ignore its remaining frames. */
  private abortTools(): void {
    this.toolAbort.abort();
    this.toolAbort = new AbortController();
  }

  private cutTurn(): void {
    if (!this.run || this.draining) return;
    for (const id of this.run.pending) this.staleIds.add(id);
    let done!: () => void;
    const drained = new Promise<void>((r) => (done = r));
    const timer = setTimeout(() => done(), DRAIN_TIMEOUT_MS);
    this.endDrain = () => {
      clearTimeout(timer);
      done();
    };
    this.draining = drained.then(() => {
      this.draining = null;
      this.endDrain = null;
    });
    this.abortTools();
    void window.api.claude.interrupt(this.opts.key);
  }

  private settle(): Run | null {
    const run = this.run;
    this.run = null;
    // Keep a partial reply that was cut off, as pi does.
    const partial = this.state.streamingMessage as AssistantMessage | undefined;
    this.state.streamingMessage = undefined;
    if (partial && partial.content.length > 0) {
      partial.stopReason = "aborted";
      this.commit(partial);
    }
    this.flushResults();
    this.state.isStreaming = false;
    if (this.configurePending) this.applyConfigure();
    if (run) this.emit({ type: "agent_end", messages: this.state.messages });
    return run;
  }

  private finishRun(): void {
    this.settle()?.resolve();
  }

  private failRun(e: unknown): void {
    this.settle()?.reject(e instanceof Error ? e : new Error(String(e)));
  }
}

/** Quick actions (quickActions.ts) inject a "Quick action: …" user message
 *  and a run_commands call; those count as canvas activity, not conversation. */
export function isQuickAction(m: AgentMessage): boolean {
  const a = m as AssistantMessage;
  return a.role === "assistant" && a.content.every((c) => c.type === "toolCall" && c.name === "run_commands");
}
