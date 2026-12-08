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

import type { TSchema } from "typebox";
import { objAt, strAt, type Params } from "../lib/wire";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-ai";
import type { ClaudeToolCall, ClaudeUserContent } from "../types/api";
import { bookSessionCost, claimToolCallId, ClaudeStream, lastSessionCostTotal } from "./claudeStream";
import {
  describeMessages,
  isQuickAction,
  runAgentTool,
  STOPPED_RESULT,
  strings,
  uuid,
} from "./cliAgentShared";
import type { ModelOption, ThinkingLevel } from "./models";
import { CliAgentBase } from "./cliAgentBase";
import { formatTopology, type TopologyView } from "./topologyView";

const DEFAULT_CONTEXT_WINDOW = 200_000;
/** How long a new prompt waits for an interrupted turn to wind down. */
const DRAIN_TIMEOUT_MS = 5_000;

type Synced<T> = T & { claudeSynced?: true };

interface ClaudeAgentOptions {
  /** Chat session id; also the Claude Code session id. */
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
  /** Uuids of user messages sent this run that no result has consumed yet. */
  pending: Set<string>;
}

/** The subset of a tool_use block we track while it streams in. */
export class ClaudeAgent extends CliAgentBase {
  readonly harness = "claude" as const;

  /** Mirrors pi's AgentState closely enough for ChatPanel and App. */
  readonly state: {
    messages: AgentMessage[];
    streamingMessage?: AgentMessage;
    isStreaming: boolean;
    model: { id: string; name: string; contextWindow: number };
    tools: AgentTool<TSchema>[];
    thinkingLevel: ThinkingLevel;
  };

  private readonly opts: ClaudeAgentOptions;
  private offIpc: Array<() => void> = [];
  private started: Promise<boolean> | null = null;
  private run: Run | null = null;
  /** Set after Stop/rejection: drop frames until the cut-off turn's result. */
  private draining: Promise<void> | null = null;
  private endDrain: (() => void) | null = null;
  /** Last topology text sent to Claude; resent only when it changes. */
  private lastTopology: string | null = null;
  /** Builds the live assistant message from stream events. */
  private readonly stream: ClaudeStream;
  private usedToolCallIds = new Set<string>();
  private configured: { model: string; thinkingLevel: ThinkingLevel };
  /** A model/reasoning change made mid-run, applied once the run ends:
   *  main restarts the CLI to apply it, which would cut the turn short. */
  private configurePending = false;
  /** Uuids of user messages whose turn was cut off (Stop or rejection). Their
   *  late result frame, even after the drain timeout, is ignored. */
  private staleIds = new Set<string>();
  /** Where Claude Code's credential comes from, from the init frame of each
   *  turn: "none" for a claude.ai plan login, else an API key source. */
  private apiKeySource: string | null = null;
  /** Claude Code's session cost total as of the last result: each reply
   *  books only the rise over it. Undefined until the session starts; null
   *  when unknown (see bookSessionCost). */
  private costTotal: number | null | undefined;

  constructor(opts: ClaudeAgentOptions) {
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
    this.stream = new ClaudeStream({
      state: this.state,
      emit: (e) => this.emit(e),
      commit: (m) => this.commit(m),
    });
    const api = window.api.claude;
    this.offIpc.push(
      api.onEvent((key, m) => key === opts.key && this.onFrame(m as Params)),
      api.onToolCall((key, call) => key === opts.key && void this.onToolCall(call)),
      api.onClosed((key, error) => key === opts.key && this.onClosed(error)),
    );
  }

  // ---------------- pi Agent surface ----------------

  async prompt(message: AgentMessage): Promise<void> {
    if (this.run) throw new Error("The agent is already running.");
    await this.draining;
    const resumed = await this.ensureStarted();
    if (this.costTotal === undefined) this.costTotal = resumed ? lastSessionCostTotal(this.state.messages) : 0;
    const user = message as UserMessage;
    return new Promise<void>((resolve, reject) => {
      this.run = { resolve, reject, pending: new Set() };
      this.state.isStreaming = true;
      this.emit({ type: "agent_start" });
      this.deliver([user], resumed);
    });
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

  private onFrame(m: Params): void {
    if (m.type === "result") {
      const ids = strings(m.user_message_uuids);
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
        this.stream.onEvent(objAt(m, "event") ?? {});
        break;
      case "assistant":
        // Normally already built from stream events; a frame that never
        // streamed (e.g. a synthetic API-error message) is committed whole.
        if (!this.stream.streamedIds.has(strAt(m, "message", "id") ?? "")) this.stream.commitWhole(objAt(m, "message"));
        break;
      case "result":
        this.onResult(m);
        break;
    }
  }

  private commit(msg: AssistantMessage): void {
    (msg as Synced<AssistantMessage>).claudeSynced = true;
    this.state.messages = [...this.state.messages, msg];
    this.emit({ type: "message_end", message: msg });
    this.flushResults();
  }

  private async onToolCall(call: ClaudeToolCall): Promise<void> {
    const api = window.api.claude;
    // A call that arrives after Stop or a rejection must not run: it could
    // pop an approval or touch devices after the user stopped the agent.
    if (!this.run || this.draining) return api.toolResult(this.opts.key, call.callId, STOPPED_RESULT);
    const tool = this.opts.tools.find((t) => t.name === call.name);
    const signal = this.toolAbort.signal;
    // Sequential tools wait for the one before them to finish.
    const release = await this.sequential.enter(tool, signal);
    if (!release) return api.toolResult(this.opts.key, call.callId, STOPPED_RESULT);
    try {
      const { messages, streamingMessage } = this.state;
      const toolCallId = claimToolCallId(messages, streamingMessage, this.usedToolCallIds, call.name, call.args);
      this.emit({ type: "tool_execution_start", toolCallId, toolName: call.name, args: call.args });
      const run = { tool, toolCallId, name: call.name, args: call.args, signal, synced: "claudeSynced" as const };
      const { result, msg, rejected } = await runAgentTool(run);
      this.heldResults.push(msg);
      this.flushResults();
      this.emit({ type: "tool_execution_end", toolCallId, toolName: call.name, result: msg, isError: msg.isError } as AgentEvent);
      await api.toolResult(this.opts.key, call.callId, result);
      // A rejection at the approval prompt ends the run, as with pi: the
      // model gets no turn to retry or argue.
      if (rejected) {
        this.cutTurn();
        this.finishRun();
      }
    } finally {
      release();
    }
  }

  private onResult(m: Params): void {
    const run = this.run!;
    const first = run.pending.values().next().value;
    const consumed = Array.isArray(m.user_message_uuids) ? strings(m.user_message_uuids) : first ? [first] : [];
    for (const id of consumed) run.pending.delete(id);

    // Only an API key is billed per token; on a Claude plan the figure is
    // Claude Code's notional estimate, not money spent.
    const billed = !!this.apiKeySource && this.apiKeySource !== "none";
    this.costTotal = bookSessionCost(this.state.messages, m.total_cost_usd, billed, this.costTotal ?? null);
    const windows = Object.values((m.modelUsage ?? {}) as Record<string, { contextWindow?: number }>);
    const window = windows.find((u) => typeof u.contextWindow === "number")?.contextWindow;
    if (window) this.state.model = { ...this.state.model, contextWindow: window };

    if (m.is_error && m.subtype !== "success") {
      const errors = strings(m.errors);
      const detail = errors.length ? errors.join("; ") : String(m.subtype);
      this.failRun(new Error(`Claude Code: ${detail}`));
      return;
    }
    if (m.is_error) {
      this.failRun(new Error(strAt(m, "result") || "Claude Code returned an error."));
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

  protected cutTurn(): void {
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

  protected settle(): Run | null {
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

}
