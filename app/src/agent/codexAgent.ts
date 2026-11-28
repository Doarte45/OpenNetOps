// Renderer half of the Codex harness (main half: electron/codexHarness.ts).
//
// CodexAgent stands in for pi's Agent the same way ClaudeAgent does: it
// exposes the slice of pi's API that ChatPanel and App use and turns
// app-server notifications into pi-shaped events and messages, so the chat
// UI, persistence and quick actions work unchanged.
//
// Codex reports a turn as a series of items (reasoning, agent messages,
// dynamic tool calls). They map onto pi's transcript like this:
//   - reasoning summary   → a thinking block of the streaming assistant message
//   - agentMessage        → a text block of it, streamed by delta
//   - dynamicToolCall     → a toolCall block; the message is committed there,
//                           and the tool's result follows it as a toolResult
//
// As with Claude, Codex keeps its own transcript (its thread, resumed by
// main), so display messages it never saw (quick actions, or a resume that
// failed) are replayed into the next user message, and the topology is sent
// whenever it changed.

import type { TSchema } from "typebox";
import { numAt, objAt, strAt, type Params } from "../lib/wire";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  TextContent,
  ThinkingContent,
  ToolCall,
  UserMessage,
  JsonObject,
} from "@earendil-works/pi-ai";
import type { CodexToolCall, CodexUserInput } from "../types/api";
import {
  describeMessages,
  emptyUsage,
  isQuickAction,
  runAgentTool,
  STOPPED_RESULT,
  strings,
  uuid,
} from "./cliAgentShared";
import type { ModelOption, ThinkingLevel } from "./models";
import { CliAgentBase } from "./cliAgentBase";
import { formatTopology, type TopologyView } from "./topologyView";

const DEFAULT_CONTEXT_WINDOW = 256_000;
/** How long a new prompt waits for an interrupted turn to wind down. */
const DRAIN_TIMEOUT_MS = 5_000;

type Synced<T> = T & { codexSynced?: true };

interface CodexAgentOptions {
  /** Chat session id; main maps it to a Codex thread. */
  key: string;
  systemPrompt: string;
  tools: AgentTool<TSchema>[];
  getTopology: () => TopologyView;
  model: ModelOption;
  thinkingLevel: ThinkingLevel;
}

interface Run {
  resolve(): void;
  reject(e: Error): void;
}


/** Codex's token counts → pi usage. Codex counts cached input inside
 *  inputTokens; pi keeps it apart. */
export function usageFrom(u: Params | undefined, target: AssistantMessage["usage"]): void {
  if (!u) return;
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  const cached = n(u.cachedInputTokens);
  target.input = Math.max(0, n(u.inputTokens) - cached);
  target.cacheRead = cached;
  target.cacheWrite = n(u.cacheWriteInputTokens);
  target.output = n(u.outputTokens);
  target.totalTokens = target.input + target.cacheRead + target.cacheWrite + target.output;
}

export class CodexAgent extends CliAgentBase {
  readonly harness = "codex" as const;

  /** Mirrors pi's AgentState closely enough for ChatPanel and App. */
  readonly state: {
    messages: AgentMessage[];
    streamingMessage?: AgentMessage;
    isStreaming: boolean;
    model: { id: string; name: string; contextWindow: number };
    tools: AgentTool<TSchema>[];
    thinkingLevel: ThinkingLevel;
  };

  private readonly opts: CodexAgentOptions;
  private offIpc: Array<() => void> = [];
  private started: Promise<void> | null = null;
  private run: Run | null = null;
  /** Set after Stop/rejection: drop events until the cut-off turn ends. */
  private draining: Promise<void> | null = null;
  private endDrain: (() => void) | null = null;
  /** Last topology text sent to Codex; resent only when it changes. */
  private lastTopology: string | null = null;
  /** Blocks of the streaming message, by Codex item id. */
  private blocks = new Map<string, TextContent | ThinkingContent>();
  /** The assistant message that turn's next token-usage report belongs to. */
  private usageTarget: AssistantMessage | null = null;
  /** Error reported by an `error` notification, for the failed turn. */
  private turnError: string | null = null;
  private configured: { model: string; thinkingLevel: ThinkingLevel };

  constructor(opts: CodexAgentOptions) {
    super();
    this.opts = opts;
    this.configured = { model: opts.model.id, thinkingLevel: opts.thinkingLevel };
    this.state = {
      messages: [],
      isStreaming: false,
      model: { id: opts.model.id, name: opts.model.name, contextWindow: DEFAULT_CONTEXT_WINDOW },
      tools: opts.tools,
      thinkingLevel: opts.thinkingLevel,
    };
    const api = window.api.codex;
    this.offIpc.push(
      api.onEvent((key, method, params) => key === opts.key && this.onEvent(method, (params ?? {}) as Params)),
      api.onToolCall((key, call) => key === opts.key && void this.onToolCall(call)),
      api.onClosed((key, error) => key === opts.key && this.onClosed(error)),
      api.onThreadReset((key) => key === opts.key && this.onThreadReset()),
    );
  }

  // ---------------- pi Agent surface ----------------

  async prompt(message: AgentMessage): Promise<void> {
    if (this.run) throw new Error("The agent is already running.");
    await this.draining;
    await this.ensureStarted();
    const user = message as UserMessage;
    return new Promise<void>((resolve, reject) => {
      this.run = { resolve, reject };
      this.turnError = null;
      this.state.isStreaming = true;
      this.emit({ type: "agent_start" });
      this.deliver(user);
    });
  }

  // ---------------- harness-specific ----------------

  /** Apply a model/reasoning change. Codex takes both per turn, so it applies
   *  from the next prompt without restarting anything. */
  configure(model: ModelOption, thinkingLevel: ThinkingLevel): void {
    this.state.model = { ...this.state.model, id: model.id, name: model.name };
    this.state.thinkingLevel = thinkingLevel;
    if (model.id === this.configured.model && thinkingLevel === this.configured.thinkingLevel) return;
    this.configured = { model: model.id, thinkingLevel };
    if (this.started) void window.api.codex.configure(this.opts.key, this.configured);
  }

  /** Have Codex compact its own context. The display transcript is left as
   *  is: it isn't what the model reads. */
  async compactNative(): Promise<void> {
    if (this.run) return;
    await this.draining;
    await this.ensureStarted();
    return new Promise<void>((resolve, reject) => {
      this.run = { resolve, reject };
      window.api.codex.compact(this.opts.key).catch((e) => this.failRun(e));
    });
  }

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
    void window.api.codex.close(this.opts.key);
  }

  // ---------------- internals ----------------

  /** Set up main's session and load the chat's Codex thread. */
  private ensureStarted(): Promise<void> {
    if (!this.started) {
      this.started = window.api.codex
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
          // A new thread has seen nothing, whatever an earlier one had.
          if (!r.resumed) this.forgetSynced();
        })
        .catch((e) => {
          this.started = null;
          throw e;
        });
    }
    return this.started;
  }

  /** Display messages after the last one Codex has seen. */
  private unsyncedMessages(): AgentMessage[] {
    const msgs = this.state.messages;
    let i = msgs.length - 1;
    while (i >= 0 && !(msgs[i] as Synced<object>).codexSynced) i--;
    return msgs.slice(i + 1);
  }

  /** Context blocks prepended to the user's text: activity Codex missed, and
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
    const input: CodexUserInput = [];
    for (const text of this.preamble()) input.push({ type: "text", text, text_elements: [] });
    const blocks = typeof user.content === "string" ? [{ type: "text" as const, text: user.content }] : user.content;
    for (const b of blocks) {
      if (b.type === "text" && b.text) input.push({ type: "text", text: b.text, text_elements: [] });
      else if (b.type === "image") input.push({ type: "image", url: `data:${b.mimeType};base64,${b.data}` });
    }
    (user as Synced<UserMessage>).codexSynced = true;
    if (!user.timestamp) user.timestamp = Date.now();
    this.state.messages = [...this.state.messages, user];
    this.emit({ type: "message_start", message: user });
    this.emit({ type: "message_end", message: user });
    window.api.codex.send(this.opts.key, uuid(), input).catch((e) => {
      // Codex never got it: leave it (and the topology) for the next
      // prompt's replay instead of marking it seen.
      delete (user as Synced<UserMessage>).codexSynced;
      this.lastTopology = topologyBefore;
      if (this.run === run) this.failRun(e);
    });
  }

  private onEvent(method: string, p: Params): void {
    if (this.draining) {
      if (method === "turn/completed") this.endDrain?.();
      return;
    }
    if (!this.run) return;
    switch (method) {
      case "item/started":
        this.onItemStarted(objAt(p, "item") ?? {});
        break;
      case "item/agentMessage/delta":
        this.appendDelta(p.itemId, "text", p.delta);
        break;
      case "item/reasoning/summaryTextDelta":
        this.appendDelta(p.itemId, "thinking", p.delta);
        break;
      case "item/completed":
        this.onItemCompleted(objAt(p, "item") ?? {});
        break;
      case "thread/tokenUsage/updated": {
        if (this.usageTarget) usageFrom(objAt(p, "tokenUsage", "last"), this.usageTarget.usage);
        const window = numAt(p, "tokenUsage", "modelContextWindow");
        if (window !== undefined) this.state.model = { ...this.state.model, contextWindow: window };
        break;
      }
      case "error":
        if (!p.willRetry) this.turnError = strAt(p, "error", "message") ?? "Codex reported an error.";
        break;
      case "turn/completed":
        this.onTurnCompleted(objAt(p, "turn") ?? {});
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
        api: "openai-responses",
        provider: "openai-codex",
        model: this.state.model.id,
        usage: emptyUsage(),
        stopReason: "stop",
        timestamp: Date.now(),
      };
      this.blocks.clear();
      this.state.streamingMessage = msg;
      this.usageTarget = msg;
      this.emit({ type: "turn_start" });
      this.emit({ type: "message_start", message: msg });
    }
    return msg;
  }

  private onItemStarted(item: Params): void {
    const id = String(item.id ?? "");
    if (item.type === "agentMessage") {
      const msg = this.streaming();
      const block: TextContent = { type: "text", text: strAt(item, "text") ?? "" };
      this.blocks.set(id, block);
      msg.content.push(block);
      this.update(msg);
    } else if (item.type === "reasoning") {
      const msg = this.streaming();
      const block: ThinkingContent = { type: "thinking", thinking: strings(item.summary).join("\n") };
      this.blocks.set(id, block);
      msg.content.push(block);
      this.update(msg);
    } else if (item.type === "dynamicToolCall") {
      // The call ends this assistant message; its result follows it.
      const msg = this.streaming();
      const call: ToolCall = { type: "toolCall", id, name: String(item.tool ?? ""), arguments: (objAt(item, "arguments") ?? {}) as JsonObject };
      msg.content.push(call);
      msg.stopReason = "toolUse";
      this.commitStreaming();
    }
  }

  private appendDelta(itemId: unknown, kind: "text" | "thinking", delta: unknown): void {
    const block = this.blocks.get(String(itemId));
    if (!block || typeof delta !== "string") return;
    if (kind === "text" && block.type === "text") block.text += delta;
    else if (kind === "thinking" && block.type === "thinking") block.thinking += delta;
    else return;
    this.update(this.state.streamingMessage as AssistantMessage);
  }

  private onItemCompleted(item: Params): void {
    const block = this.blocks.get(String(item.id ?? ""));
    // The completed item is authoritative; deltas can be dropped or partial.
    if (item.type === "agentMessage" && block?.type === "text" && typeof item.text === "string") {
      block.text = item.text;
      this.update(this.state.streamingMessage as AssistantMessage);
    }
  }

  private update(msg: AssistantMessage | undefined): void {
    if (msg) this.emit({ type: "message_update", message: msg, assistantMessageEvent: undefined as never });
  }

  private commitStreaming(): void {
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (!msg) return;
    this.state.streamingMessage = undefined;
    this.blocks.clear();
    (msg as Synced<AssistantMessage>).codexSynced = true;
    this.state.messages = [...this.state.messages, msg];
    this.emit({ type: "message_end", message: msg });
    this.flushResults();
  }

  private onTurnCompleted(turn: Params): void {
    // Drop an empty message (e.g. reasoning never surfaced as text).
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (msg && msg.content.length === 0) this.state.streamingMessage = undefined;
    this.commitStreaming();
    if (turn.status === "failed") {
      this.failRun(new Error(`Codex: ${strAt(turn, "error", "message") ?? this.turnError ?? "the turn failed."}`));
      return;
    }
    this.finishRun();
  }

  private async onToolCall(call: CodexToolCall): Promise<void> {
    const api = window.api.codex;
    // A call that arrives after Stop or a rejection must not run: it could
    // pop an approval or touch devices after the user stopped the agent.
    if (!this.run || this.draining) return api.toolResult(this.opts.key, call.callId, STOPPED_RESULT);
    const tool = this.opts.tools.find((t) => t.name === call.name);
    const signal = this.toolAbort.signal;
    const release = await this.sequential.enter(tool, signal);
    if (!release) return api.toolResult(this.opts.key, call.callId, STOPPED_RESULT);
    try {
      const toolCallId = call.toolCallId;
      this.emit({ type: "tool_execution_start", toolCallId, toolName: call.name, args: call.args });
      const run = { tool, toolCallId, name: call.name, args: call.args, signal, synced: "codexSynced" as const };
      const { result, msg, rejected } = await runAgentTool(run);
      this.heldResults.push(msg);
      this.flushResults();
      this.emit({ type: "tool_execution_end", toolCallId, toolName: call.name, result: msg, isError: msg.isError } as AgentEvent);
      await api.toolResult(this.opts.key, call.callId, result);
      // A rejection at the approval prompt ends the run, as with pi.
      if (rejected) {
        this.cutTurn();
        this.finishRun();
      }
    } finally {
      release();
    }
  }

  private onClosed(error: string | null): void {
    // main restarts Codex on the next send and resumes the thread.
    this.endDrain?.();
    if (this.run) this.failRun(new Error(error ? `Codex exited: ${error}` : "Codex exited."));
  }

  /** Codex lost the thread and main started a new one: nothing is seen any
   *  more, so the next prompt replays the whole conversation. */
  private onThreadReset(): void {
    this.forgetSynced();
  }

  private forgetSynced(): void {
    for (const m of this.state.messages) delete (m as Synced<object>).codexSynced;
    this.lastTopology = null;
  }

  /** Stop the in-flight turn and ignore its remaining events. */
  protected cutTurn(): void {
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
    void window.api.codex.interrupt(this.opts.key);
  }

  protected settle(): Run | null {
    const run = this.run;
    this.run = null;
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

}
