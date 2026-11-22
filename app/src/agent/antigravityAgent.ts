// Renderer half of the Antigravity harness (main half:
// electron/antigravityHarness.ts).
//
// AntigravityAgent stands in for pi's Agent the same way ClaudeAgent and
// CodexAgent do: it exposes the slice of pi's API that ChatPanel and App use
// and turns ACP session/update notifications into pi-shaped events and
// messages, so the chat UI, persistence and quick actions work unchanged.
//
// An ACP turn streams as updates, ending when session/prompt returns (main
// forwards that as an `end` event). They map onto pi's transcript like this:
//   - agent_thought_chunk  → a thinking block of the streaming assistant message
//   - agent_message_chunk  → a text block of it
//   - tool_call (ours)     → a toolCall block; the message is committed there,
//                            and the tool's result follows it as a toolResult
// Built-in tool calls agy attempts are denied by main's gate and not shown.
//
// As with the other CLI harnesses, agy keeps its own transcript (its session,
// resumed by main), so display messages it never saw (quick actions, or a
// resume that failed) are replayed into the next user message, and the
// topology is sent whenever it changed.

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
import type { AntigravityToolCall, AntigravityUserContent, ClaudeToolResult } from "../types/api";
import { describeMessages, emptyUsage, isQuickAction } from "./claudeAgent";
import type { ModelOption, ThinkingLevel } from "./models";
import { formatTopology, isRejected, type TopologyView } from "./tools";

const DEFAULT_CONTEXT_WINDOW = 1_048_576;
/** How long a new prompt waits for an interrupted turn to wind down. */
const DRAIN_TIMEOUT_MS = 5_000;
/** agy names OpenNetOps' MCP tools mcp_<server>_<tool>. Keep in sync with
 *  TOOL_PREFIX in antigravityHarness.ts. */
export const TOOL_PREFIX = "mcp_opennetops_";

type Synced<T> = T & { agySynced?: true };

interface AntigravityAgentOptions {
  /** Chat session id; main maps it to an agy session. */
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
}

type Params = Record<string, any>;

/** ACP's per-turn usage → pi usage. agy counts cached tokens apart from
 *  inputTokens already (input + cached read + output = total), as pi does.
 *  Thinking tokens are billed as output. */
export function usageFrom(u: Params | null | undefined, target: AssistantMessage["usage"]): void {
  if (!u) return;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  target.input = n(u.inputTokens);
  target.cacheRead = n(u.cachedReadTokens);
  target.cacheWrite = n(u.cachedWriteTokens);
  target.output = n(u.outputTokens) + n(u.thoughtTokens);
  target.totalTokens = target.input + target.cacheRead + target.cacheWrite + target.output;
}

/** agy adds a `toolSummary` to every call's arguments. */
function cleanArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const { toolSummary: _summary, ...rest } = args as Record<string, unknown>;
  return rest;
}

export class AntigravityAgent {
  readonly harness = "antigravity" as const;

  /** Mirrors pi's AgentState closely enough for ChatPanel and App. */
  readonly state: {
    messages: AgentMessage[];
    streamingMessage?: AgentMessage;
    isStreaming: boolean;
    model: { id: string; name: string; contextWindow: number };
    tools: AgentTool<any>[];
    thinkingLevel: ThinkingLevel;
  };

  private readonly opts: AntigravityAgentOptions;
  private listeners = new Set<(e: AgentEvent) => void>();
  private offIpc: Array<() => void> = [];
  private started: Promise<void> | null = null;
  private run: Run | null = null;
  /** Messages sent while running; delivered when the run ends (continue()). */
  private queue: UserMessage[] = [];
  /** Set after Stop/rejection: drop events until the cut-off turn ends. */
  private draining: Promise<void> | null = null;
  private endDrain: (() => void) | null = null;
  /** Last topology text sent to agy; resent only when it changes. */
  private lastTopology: string | null = null;
  /** ACP toolCallIds already shown (agy repeats tool_call updates). */
  private seenCalls = new Set<string>();
  /** Tool results waiting for their assistant message to be committed. */
  private heldResults: ToolResultMessage[] = [];
  /** The turn's last assistant message, which gets the turn's usage. */
  private usageTarget: AssistantMessage | null = null;
  private configured: { model: string; thinkingLevel: ThinkingLevel };
  private toolAbort = new AbortController();
  /** Tail of the queue of executionMode "sequential" tools (the approval-gated
   *  ones): only one approval can be on screen at a time. */
  private sequentialTail: Promise<void> = Promise.resolve();

  constructor(opts: AntigravityAgentOptions) {
    this.opts = opts;
    this.configured = { model: opts.model.id, thinkingLevel: opts.thinkingLevel };
    this.state = {
      messages: [],
      isStreaming: false,
      model: { id: opts.model.id, name: opts.model.name, contextWindow: DEFAULT_CONTEXT_WINDOW },
      tools: opts.tools,
      thinkingLevel: opts.thinkingLevel,
    };
    const api = window.api.antigravity;
    this.offIpc.push(
      api.onEvent((key, kind, payload) => key === opts.key && this.onEvent(kind, (payload ?? {}) as Params)),
      api.onToolCall((key, call) => key === opts.key && void this.onToolCall(call)),
      api.onClosed((key, error) => key === opts.key && this.onClosed(error)),
      api.onSessionReset((key) => key === opts.key && this.forgetSynced()),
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
    await this.ensureStarted();
    const user = message as UserMessage;
    return new Promise<void>((resolve, reject) => {
      this.run = { resolve, reject };
      this.state.isStreaming = true;
      this.emit({ type: "agent_start" });
      this.deliver(user);
    });
  }

  async continue(): Promise<void> {
    if (this.queue.length === 0) return;
    const [first, ...rest] = this.queue;
    this.queue = rest;
    await this.prompt(first);
  }

  /** Queue a message typed while the agent is working (ACP has no steering);
   *  ChatPanel's send() loop delivers it with continue() once the run ends. */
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

  /** Apply a model/reasoning change. Main sets both on the session before the
   *  next turn, so nothing restarts. */
  configure(model: ModelOption, thinkingLevel: ThinkingLevel): void {
    this.state.model = { ...this.state.model, id: model.id, name: model.name };
    this.state.thinkingLevel = thinkingLevel;
    if (model.id === this.configured.model && thinkingLevel === this.configured.thinkingLevel) return;
    this.configured = { model: model.id, thinkingLevel };
    if (this.started) void window.api.antigravity.configure(this.opts.key, this.configured);
  }

  /** Have agy compact its own context. The display transcript is left as is:
   *  it isn't what the model reads. */
  async compactNative(): Promise<void> {
    if (this.run) return;
    await this.draining;
    await this.ensureStarted();
    return new Promise<void>((resolve, reject) => {
      // No assistant message: whatever agy says about compacting is dropped.
      this.run = { resolve, reject };
      this.compacting = true;
      window.api.antigravity.compact(this.opts.key).catch((e) => this.failRun(e));
    });
  }

  private compacting = false;

  dispose(): void {
    for (const off of this.offIpc) off();
    this.offIpc = [];
    // Stop listeners first so nothing is written into whichever thread is
    // active now, then settle a run in flight so prompt()'s caller returns.
    this.listeners.clear();
    this.queue = [];
    this.abortTools();
    const run = this.run;
    this.run = null;
    this.state.isStreaming = false;
    run?.resolve();
    void window.api.antigravity.close(this.opts.key);
  }

  // ---------------- internals ----------------

  private emit(e: AgentEvent): void {
    for (const l of this.listeners) l(e);
  }

  /** Set up main's session and load the chat's agy session. */
  private ensureStarted(): Promise<void> {
    if (!this.started) {
      this.started = window.api.antigravity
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
        .then((r) => {
          // A new session has seen nothing, whatever an earlier one had.
          if (!r.resumed) this.forgetSynced();
        })
        .catch((e) => {
          this.started = null;
          throw e;
        });
    }
    return this.started;
  }

  /** Display messages after the last one agy has seen. */
  private unsyncedMessages(): AgentMessage[] {
    const msgs = this.state.messages;
    let i = msgs.length - 1;
    while (i >= 0 && !(msgs[i] as Synced<object>).agySynced) i--;
    return msgs.slice(i + 1);
  }

  /** Context blocks prepended to the user's text: activity agy missed, and
   *  the topology when it changed. */
  private preamble(): string[] {
    const blocks: string[] = [];
    const missed = this.unsyncedMessages();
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

  private deliver(user: UserMessage): void {
    const run = this.run!;
    const topologyBefore = this.lastTopology;
    const content: AntigravityUserContent = [];
    const blocks = typeof user.content === "string" ? [{ type: "text" as const, text: user.content }] : user.content;
    // The user's own words go first, so a leading "/" is checked (and
    // neutralized by main) on what they typed, not on our context blocks.
    for (const b of blocks) {
      if (b.type === "text" && b.text) content.push({ type: "text", text: b.text });
      else if (b.type === "image") content.push({ type: "image", mimeType: b.mimeType, data: b.data });
    }
    for (const text of this.preamble()) content.push({ type: "text", text });
    (user as Synced<UserMessage>).agySynced = true;
    if (!user.timestamp) user.timestamp = Date.now();
    this.state.messages = [...this.state.messages, user];
    this.emit({ type: "message_start", message: user });
    this.emit({ type: "message_end", message: user });
    window.api.antigravity.send(this.opts.key, content).catch((e) => {
      // agy never got it: leave it (and the topology) for the next prompt's
      // replay instead of marking it seen.
      delete (user as Synced<UserMessage>).agySynced;
      this.lastTopology = topologyBefore;
      if (this.run === run) this.failRun(e);
    });
  }

  private onEvent(kind: string, p: Params): void {
    if (this.draining) {
      if (kind === "end" || kind === "error") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    if (kind === "end") return this.onTurnEnd(p);
    if (kind === "error") return this.failRun(new Error(`Antigravity: ${p.message ?? "the turn failed."}`));
    if (kind !== "update" || this.compacting) return;
    switch (p.sessionUpdate) {
      case "agent_message_chunk":
        if (p.content?.type === "text") this.appendText("text", String(p.content.text ?? ""));
        break;
      case "agent_thought_chunk":
        if (p.content?.type === "text") this.appendText("thinking", String(p.content.text ?? ""));
        break;
      case "tool_call":
      case "tool_call_update":
        this.onToolCallUpdate(p);
        break;
      case "usage_update":
        if (typeof p.size === "number" && p.size > 0) {
          this.state.model = { ...this.state.model, contextWindow: p.size };
        }
        break;
    }
  }

  /** The assistant message being streamed, started on first use. */
  private streaming(): AssistantMessage {
    let msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (!msg) {
      msg = {
        role: "assistant",
        content: [],
        api: "google-generative-ai",
        provider: "google-antigravity",
        model: this.state.model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };
      this.state.streamingMessage = msg;
      this.usageTarget = msg;
      this.emit({ type: "turn_start" });
      this.emit({ type: "message_start", message: msg });
    }
    return msg;
  }

  private appendText(kind: "text" | "thinking", chunk: string): void {
    if (!chunk) return;
    const msg = this.streaming();
    const last = msg.content.at(-1);
    if (kind === "text" && last?.type === "text") last.text += chunk;
    else if (kind === "thinking" && last?.type === "thinking") last.thinking += chunk;
    else if (kind === "text") msg.content.push({ type: "text", text: chunk } as TextContent);
    else msg.content.push({ type: "thinking", thinking: chunk } as ThinkingContent);
    this.update(msg);
  }

  private onToolCallUpdate(p: Params): void {
    const name = String(p.name ?? "");
    const id = String(p.toolCallId ?? "");
    // Built-ins are denied by main's gate; only our tools are shown.
    if (!name.startsWith(TOOL_PREFIX) || !id || this.seenCalls.has(id)) return;
    this.seenCalls.add(id);
    // The call ends this assistant message; its result follows it.
    const msg = this.streaming();
    const call: ToolCall = {
      type: "toolCall",
      id,
      name: name.slice(TOOL_PREFIX.length),
      arguments: cleanArgs(p.rawInput ?? p.args),
    };
    msg.content.push(call);
    msg.stopReason = "toolUse";
    this.commitStreaming();
  }

  private update(msg: AssistantMessage | undefined): void {
    if (msg) this.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  private commitStreaming(): void {
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (!msg) return;
    this.state.streamingMessage = undefined;
    (msg as Synced<AssistantMessage>).agySynced = true;
    this.state.messages = [...this.state.messages, msg];
    this.emit({ type: "message_end", message: msg });
    this.flushResults();
  }

  private onTurnEnd(p: Params): void {
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (msg && msg.content.length === 0) this.state.streamingMessage = undefined;
    this.commitStreaming();
    if (this.usageTarget) usageFrom(p.usage, this.usageTarget.usage);
    if (p.stopReason === "refusal") {
      this.failRun(new Error("Antigravity: the model refused to continue."));
      return;
    }
    this.finishRun();
  }

  private async onToolCall(call: AntigravityToolCall): Promise<void> {
    const stopped = (): Promise<void> =>
      window.api.antigravity.toolResult(this.opts.key, call.callId, {
        content: [{ type: "text", text: "Stopped by the user." }],
        isError: true,
      });
    // A call that arrives after Stop or a rejection must not run: it could
    // pop an approval or touch devices after the user stopped the agent.
    if (!this.run || this.draining) return stopped();
    const tool = this.opts.tools.find((t) => t.name === call.name);
    const signal = this.toolAbort.signal;
    let release = () => {};
    if (tool?.executionMode === "sequential") {
      const prev = this.sequentialTail;
      this.sequentialTail = new Promise<void>((r) => (release = r));
      await prev;
      if (signal.aborted) {
        release();
        return stopped();
      }
    }
    try {
      await this.executeTool(call, tool, signal);
    } finally {
      release();
    }
  }

  private async executeTool(
    call: AntigravityToolCall,
    tool: AntigravityAgentOptions["tools"][number] | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const toolCallId = call.toolCallId;
    // The tool_call update normally shows the call first; if it hasn't (or
    // never will), show it now so the result has a call to follow.
    if (!this.seenCalls.has(toolCallId)) {
      this.onToolCallUpdate({ name: TOOL_PREFIX + call.name, toolCallId, rawInput: call.args });
    }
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
        c.type === "text"
          ? ({ type: "text", text: c.text } as TextContent)
          : ({ type: "image", data: c.data, mimeType: c.mimeType } as ImageContent),
      ),
      details,
      isError: !!result.isError,
      timestamp: Date.now(),
      agySynced: true,
    };
    this.heldResults.push(msg);
    this.flushResults();
    this.emit({ type: "tool_execution_end", toolCallId, toolName: call.name, result: msg, isError: msg.isError } as AgentEvent);
    await window.api.antigravity.toolResult(this.opts.key, call.callId, result);
    // A rejection at the approval prompt ends the run, as with pi.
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

  private onClosed(error: string | null): void {
    // main restarts agy on the next send and resumes the session.
    this.endDrain?.();
    if (this.run) this.failRun(new Error(error ? `Antigravity exited: ${error}` : "Antigravity exited."));
  }

  /** Nothing is seen any more (agy lost the session): the next prompt
   *  replays the whole conversation. */
  private forgetSynced(): void {
    for (const m of this.state.messages) delete (m as Synced<object>).agySynced;
    this.lastTopology = null;
  }

  private abortTools(): void {
    this.toolAbort.abort();
    this.toolAbort = new AbortController();
  }

  /** Stop the in-flight turn and ignore its remaining events. */
  private cutTurn(): void {
    if (!this.run || this.draining) return;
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
    void window.api.antigravity.interrupt(this.opts.key);
  }

  private settle(): Run | null {
    const run = this.run;
    this.run = null;
    this.compacting = false;
    // Keep a partial reply that was cut off, as pi does.
    const partial = this.state.streamingMessage as AssistantMessage | undefined;
    if (partial && partial.content.length > 0) {
      partial.stopReason = "aborted";
      this.commitStreaming();
    } else {
      this.state.streamingMessage = undefined;
    }
    this.flushResults();
    this.usageTarget = null;
    this.state.isStreaming = false;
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
