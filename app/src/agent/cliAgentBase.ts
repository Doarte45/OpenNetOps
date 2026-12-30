// What the CLI harness agents (ClaudeAgent, CodexAgent, AntigravityAgent)
// share: the slice of pi's Agent surface that ChatPanel and App use, and the
// lifecycle of a run behind it:
//
//   wait for the last turn to drain → start the CLI → go live → deliver
//   → stop, or the CLI ends the turn → settle
//
// Until the run is live nothing has been sent, so Stop and dispose only have
// to call it off. After that they interrupt the CLI, and events are dropped
// until the turn that was cut off ends (draining).
//
// A harness supplies the rest as hooks: how its messages are built and sent,
// what its events mean (it calls finishRun or failRun when the turn ends),
// and whatever it has to track of its own.

import type { TSchema } from "typebox";
import type { AgentEvent, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent, TextContent, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { CliHarnessApi } from "../types/api";
import { SYNCED_FLAG, type CliHarness, type SyncedFlag } from "../types/harness";
import {
  drain,
  replayBlock,
  runAgentTool,
  SequentialGate,
  STOPPED_RESULT,
  toolSpecs,
  unsyncedMessages,
  type MaybeSynced,
} from "./cliAgentShared";
import { useHarnessErrors } from "./harnessErrorStore";
import type { ModelOption, ThinkingLevel } from "./models";
import { formatTopology, type TopologyView } from "./topologyView";

/** How long a new run waits for an interrupted turn to wind down. */
const DRAIN_TIMEOUT_MS = 5_000;

/** What every CLI harness agent is built from (agent.ts createAgent). */
export interface CliAgentOptions {
  /** Thread id. Claude Code uses it as its own session id; main maps it to
   *  the Codex thread or agy session. */
  key: string;
  systemPrompt: string;
  tools: AgentTool<TSchema>[];
  getTopology: () => TopologyView;
  model: ModelOption;
  thinkingLevel: ThinkingLevel;
}

export interface CliAgentSpec<H extends CliHarness> {
  harness: H;
  /** As in "<name> exited". */
  name: string;
  /** Used until the CLI reports the model's real window. */
  contextWindow: number;
}

/** A tool call main forwards from the CLI. */
interface CliToolCall {
  callId: string;
  name: string;
  args: unknown;
}

/** The part of a harness's IPC that works the same for all of them. */
type SharedApi = Pick<
  CliHarnessApi<never, never, CliToolCall>,
  "start" | "interrupt" | "configure" | "close" | "toolResult" | "onToolCall" | "onClosed"
>;

interface Run {
  /** `completed` is false when the run was stopped. */
  resolve(completed: boolean): void;
  reject(e: Error): void;
}

/** A run that isn't live yet. */
interface StartingRun extends Run {
  /** Stop was pressed before anything was sent. */
  onStopped?(): void;
}

export abstract class CliAgentBase<Content, Call extends CliToolCall, H extends CliHarness = CliHarness> {
  readonly harness: H;

  /** Mirrors pi's AgentState closely enough for ChatPanel and App. */
  readonly state: {
    messages: AgentMessage[];
    streamingMessage?: AgentMessage;
    isStreaming: boolean;
    model: { id: string; name: string; contextWindow: number };
    tools: AgentTool<TSchema>[];
    thinkingLevel: ThinkingLevel;
  };

  /** Removed on dispose. Subclasses add their own event subscriptions. */
  protected readonly offIpc: Array<() => void> = [];
  /** The CLI's start, shared by every run until the session is lost. */
  protected started: Promise<void> | null = null;
  /** The live run: its message is on its way to the CLI, or there already. */
  protected run: Run | null = null;
  /** Set after Stop/rejection: drop events until the cut-off turn ends. */
  protected draining: Promise<void> | null = null;
  protected endDrain: (() => void) | null = null;

  private readonly name: string;
  private readonly syncedFlag: SyncedFlag;
  /** The run waiting to go live, if any. */
  private starting: StartingRun | null = null;
  private disposed = false;
  private listeners = new Set<(e: AgentEvent) => void>();
  /** Messages sent while running; delivered when the run ends (continue()). */
  private queue: UserMessage[] = [];
  /** Tool results waiting for their assistant message to be committed. */
  private heldResults: ToolResultMessage[] = [];
  /** Aborted on Stop, rejection and dispose; handed to tool.execute so a
   *  gated tool whose approval resolves after Stop doesn't run (as with pi). */
  private toolAbort = new AbortController();
  /** Runs the approval-gated tools one at a time: a CLI may call several
   *  tools at once, and only one approval can be on screen at a time. */
  private readonly sequential = new SequentialGate();
  /** Last topology text sent to the CLI; resent only when it changes. */
  private lastTopology: string | null = null;
  private configured: { model: string; thinkingLevel: ThinkingLevel };

  constructor(
    protected readonly opts: CliAgentOptions,
    spec: CliAgentSpec<H>,
  ) {
    this.harness = spec.harness;
    this.name = spec.name;
    this.syncedFlag = SYNCED_FLAG[spec.harness];
    this.configured = { model: opts.model.id, thinkingLevel: opts.thinkingLevel };
    this.state = {
      messages: [],
      isStreaming: false,
      model: { id: opts.model.id, name: opts.model.name, contextWindow: spec.contextWindow },
      tools: opts.tools,
      thinkingLevel: opts.thinkingLevel,
    };
    this.offIpc.push(
      this.api.onToolCall((key, call) => key === opts.key && void this.onToolCall(call as Call)),
      this.api.onClosed((key, error) => key === opts.key && this.onClosed(error)),
    );
  }

  // ---------------- what a harness supplies ----------------

  /** The CLI's form of a user message. `context` is what it goes with: the
   *  activity the CLI missed, and the topology when it changed. */
  protected abstract compose(context: string[], blocks: Array<TextContent | ImageContent>): Content;
  protected abstract send(content: Content): Promise<void>;
  /** Ask the CLI to compact its context. */
  protected abstract sendCompact(): Promise<void>;
  /** The id of the transcript's toolCall block this call belongs to. */
  protected abstract toolCallIdFor(call: Call): string;
  /** The CLI started; `resumed` says whether it still had the conversation. */
  protected onStarted(_resumed: boolean): void {}
  /** The live turn is about to be interrupted. */
  protected onCut(): void {}
  /** The run is over; its agent_end hasn't been emitted yet. */
  protected onSettled(): void {}

  // ---------------- pi Agent surface ----------------

  subscribe(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async prompt(message: AgentMessage): Promise<void> {
    if (this.run || this.starting) throw new Error("The agent is already running.");
    const user = message as UserMessage;
    await this.startRun(
      () => {
        this.state.isStreaming = true;
        this.emit({ type: "agent_start" });
        this.deliver(user);
      },
      // Keep what the user typed. The CLI never got it, so it isn't marked
      // seen and the next prompt replays it.
      () => this.appendUser(user),
    );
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
    const starting = this.starting;
    if (starting) {
      this.starting = null;
      starting.onStopped?.();
      starting.resolve(false);
      return;
    }
    this.stopRun();
  }

  // ---------------- CLI harness extras ----------------

  /** Apply a model/reasoning change; it takes effect from the next prompt. */
  configure(model: ModelOption, thinkingLevel: ThinkingLevel): void {
    this.state.model = { ...this.state.model, id: model.id, name: model.name };
    this.state.thinkingLevel = thinkingLevel;
    if (model.id === this.configured.model && thinkingLevel === this.configured.thinkingLevel) return;
    this.configured = { model: model.id, thinkingLevel };
    this.applyConfigure();
  }

  /** Have the CLI compact its own context. The display transcript is left as
   *  is: it isn't what the model reads. False if it was stopped, or a run was
   *  in the way. */
  async compactNative(): Promise<boolean> {
    if (this.run || this.starting) return false;
    return this.startRun((run) => {
      this.sendCompact().catch((e) => this.run === run && this.failRun(e));
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.offIpc.splice(0)) off();
    // Stop listeners first: the transcript must not be written into whatever
    // thread is active now. Then settle a run in flight, so whoever awaits
    // prompt() (ChatPanel's send loop) doesn't stay "running" forever.
    this.listeners.clear();
    this.queue = [];
    this.abortTools();
    const run = this.run ?? this.starting;
    this.run = null;
    this.starting = null;
    this.state.isStreaming = false;
    run?.resolve(false);
    this.endDrain?.();
    void this.api.close(this.opts.key);
  }

  // ---------------- run lifecycle ----------------

  /** Take a run from asked-for to live, then call `begin` to deliver it.
   *  Resolves when the run ends: false if it was stopped, at any point. */
  private startRun(begin: (run: Run) => void, onStopped?: () => void): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    return new Promise<boolean>((resolve, reject) => {
      const run: StartingRun = { resolve, reject, onStopped };
      this.starting = run;
      void this.goLive(run, begin);
    });
  }

  private async goLive(run: StartingRun, begin: (run: Run) => void): Promise<void> {
    // Stop and dispose clear `starting` (and a later prompt replaces it), so
    // every wait is followed by a check that this run is still wanted.
    try {
      await this.draining;
      if (this.starting !== run) return;
      await this.ensureStarted();
      if (this.starting !== run) return;
    } catch (e) {
      if (this.starting !== run) return;
      this.starting = null;
      run.reject(e as Error);
      return;
    }
    this.starting = null;
    this.run = run;
    try {
      begin(run);
    } catch (e) {
      this.failRun(e);
    }
  }

  /** Set up main's session and load the thread's conversation in the CLI. */
  private ensureStarted(): Promise<void> {
    this.started ??= this.api
      .start({
        key: this.opts.key,
        systemPrompt: this.opts.systemPrompt,
        tools: toolSpecs(this.opts.tools),
        ...this.configured,
      })
      .then((r) => {
        // A new conversation has seen nothing, whatever an earlier one had.
        // Done once per start: what's sent from here on has been seen.
        if (!r.resumed) this.forgetSynced();
        this.onStarted(r.resumed);
      })
      .catch((e) => {
        this.started = null;
        throw e;
      });
    return this.started;
  }

  private deliver(user: UserMessage): void {
    const run = this.run;
    const topologyBefore = this.lastTopology;
    const blocks = typeof user.content === "string" ? [{ type: "text" as const, text: user.content }] : user.content;
    const content = this.compose(this.preamble(), blocks);
    (user as MaybeSynced)[this.syncedFlag] = true;
    this.appendUser(user);
    this.send(content).catch((e) => {
      // The CLI never got it: leave it (and the topology) for the next
      // prompt's replay instead of marking it seen.
      delete (user as MaybeSynced)[this.syncedFlag];
      this.lastTopology = topologyBefore;
      if (this.run === run) this.failRun(e);
    });
  }

  /** Interrupt the live run and end it (Stop, or a rejected Approval). */
  private stopRun(): void {
    this.cutTurn();
    this.settle()?.resolve(false);
  }

  /** Stop the in-flight turn and ignore its remaining events. */
  private cutTurn(): void {
    if (!this.run || this.draining) return;
    this.onCut();
    const { drained, end } = drain(DRAIN_TIMEOUT_MS);
    this.endDrain = end;
    this.draining = drained.then(() => {
      this.draining = null;
      this.endDrain = null;
    });
    this.abortTools();
    void this.api.interrupt(this.opts.key);
  }

  /** The CLI finished the turn. */
  protected finishRun(): void {
    this.settle()?.resolve(true);
  }

  /** End the run with an error, and keep it as the harness's last error
   *  (Settings shows it on the harness's card). */
  protected failRun(e: unknown): void {
    const run = this.settle();
    if (!run) return;
    const error = e instanceof Error ? e : new Error(String(e));
    useHarnessErrors.getState().record(this.harness, this.opts.key, error.message);
    run.reject(error);
  }

  /** End the run: keep a partial reply, flush results, emit agent_end.
   *  Returns the run that was in flight, if any. */
  private settle(): Run | null {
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
    this.state.isStreaming = false;
    this.onSettled();
    if (run) this.emit({ type: "agent_end", messages: this.state.messages });
    return run;
  }

  /** The CLI process exited. main restarts it on the next send. */
  protected onClosed(error: string | null): void {
    this.endDrain?.();
    if (this.run) this.failRun(new Error(error ? `${this.name} exited: ${error}` : `${this.name} exited.`));
  }

  /** Tell main about a new model/reasoning. Before the CLI has started
   *  there's nothing to tell: start() sends the current choice. */
  protected applyConfigure(): void {
    if (this.started) void this.api.configure(this.opts.key, this.configured);
  }

  // ---------------- tool calls ----------------

  private async onToolCall(call: Call): Promise<void> {
    const { key, tools } = this.opts;
    // A call that arrives after Stop or a rejection must not run: it could
    // pop an approval or touch devices after the user stopped the agent.
    if (!this.run || this.draining) return this.api.toolResult(key, call.callId, STOPPED_RESULT);
    const tool = tools.find((t) => t.name === call.name);
    const signal = this.toolAbort.signal;
    // Sequential tools wait for the one before them to finish.
    const release = await this.sequential.enter(tool, signal);
    if (!release) return this.api.toolResult(key, call.callId, STOPPED_RESULT);
    try {
      const { name, args } = call;
      const toolCallId = this.toolCallIdFor(call);
      this.emit({ type: "tool_execution_start", toolCallId, toolName: name, args });
      const { result, msg, rejected } = await runAgentTool({ tool, toolCallId, name, args, signal, synced: this.syncedFlag });
      this.heldResults.push(msg);
      this.flushResults();
      this.emit({ type: "tool_execution_end", toolCallId, toolName: name, result: msg, isError: msg.isError } as AgentEvent);
      await this.api.toolResult(key, call.callId, result);
      // A rejection at the approval prompt ends the run, as with pi: the
      // model gets no turn to retry or argue.
      if (rejected) this.stopRun();
    } finally {
      release();
    }
  }

  private abortTools(): void {
    this.toolAbort.abort();
    this.toolAbort = new AbortController();
  }

  // ---------------- transcript ----------------

  protected emit(e: AgentEvent): void {
    for (const l of this.listeners) l(e);
  }

  private appendUser(user: UserMessage): void {
    if (!user.timestamp) user.timestamp = Date.now();
    this.state.messages = [...this.state.messages, user];
    this.emit({ type: "message_start", message: user });
    this.emit({ type: "message_end", message: user });
  }

  /** Append a finished assistant message. */
  protected commit(msg: AssistantMessage): void {
    (msg as MaybeSynced)[this.syncedFlag] = true;
    this.state.messages = [...this.state.messages, msg];
    this.emit({ type: "message_end", message: msg });
    this.flushResults();
  }

  /** Move the streaming message, if there is one, into the transcript. */
  protected commitStreaming(): void {
    const msg = this.state.streamingMessage as AssistantMessage | undefined;
    if (!msg) return;
    this.state.streamingMessage = undefined;
    this.commit(msg);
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

  // ---------------- what the CLI has seen ----------------

  /** Nothing is seen any more (the CLI lost the conversation): the next
   *  prompt replays all of it. */
  protected forgetSynced(): void {
    for (const m of this.state.messages) delete (m as MaybeSynced)[this.syncedFlag];
    this.lastTopology = null;
  }

  /** Context blocks that go with the user's text: activity the CLI missed,
   *  and the topology when it changed. */
  private preamble(): string[] {
    const missed = unsyncedMessages(this.state.messages, this.syncedFlag);
    const blocks = missed.length > 0 ? [replayBlock(missed)] : [];
    const topology = formatTopology(this.opts.getTopology());
    if (topology !== this.lastTopology) {
      blocks.push(`<topology>\n${topology}\n</topology>`);
      this.lastTopology = topology;
    }
    return blocks;
  }

  private get api(): SharedApi {
    return window.api[this.harness] as SharedApi;
  }
}
