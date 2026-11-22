// Codex harness for the agent, via `codex app-server` (JSON-RPC over stdio).
//
// Same split as the Claude harness (claudeHarness.ts): the CLI runs in main,
// while the tools stay the renderer's own pi AgentTools (approvals, vault
// unlock, Zustand store edits). This module bridges the two:
//
//   renderer CodexAgent ──codex:start/send──▶ CodexSession ──turn/start──▶ app-server
//   renderer ◀──codex:event (raw notification)── CodexSession ◀── app-server
//   app-server ─item/tool/call─▶ CodexSession ─codex:toolCall─▶ renderer
//   renderer runs the AgentTool ─codex:toolResult─▶ JSON-RPC response
//
// One app-server process serves every chat: it multiplexes threads, and each
// notification names the thread it belongs to. OpenNetOps' tools are handed
// over as "dynamic tools" (an experimental app-server API), which Codex
// stores with the thread, so a resumed thread keeps them.
//
// The CLI isn't shipped with OpenNetOps: the user's own install (found by
// codexCli.ts) runs, signed in with their own ChatGPT account or API key.
//
// Isolation: Codex would otherwise bring the user's ~/.codex setup into every
// OpenNetOps turn: its shell and file tools, plugins, apps, MCP servers,
// browser/computer use, skills, memories, AGENTS.md, and the model picked in
// config.toml (which may not even be one the account can use). isolationArgs()
// turns those off for the app-server process; every turn names its model.
// Code mode stays on: on current models Codex calls client tools from its
// code-mode `exec`, so turning it off makes the dynamic tools unreachable.
// The thread's sandbox is read-only with no network.

import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { codexCliStatus, pathToStore, requireCodexCli, writeConfiguredPath, type CodexCliStatus } from "./codexCli";
import type { CatalogModel } from "./modelCatalog";
import type { ThinkingLevel } from "./modelSettings";

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface SessionConfig {
  /** A model slug from the catalog, or CODEX_DEFAULT_MODEL_ID for the
   *  account's default model. */
  model: string;
  thinkingLevel: ThinkingLevel;
}

export interface StartRequest extends SessionConfig {
  /** Chat session id. Codex picks its own thread ids, so main keeps the
   *  chat → thread mapping (codex-threads.json). */
  key: string;
  systemPrompt: string;
  tools: ToolSpec[];
}

/** One user message, already in app-server's UserInput shape. */
export type UserContent = Array<
  { type: "text"; text: string; text_elements: [] } | { type: "image"; url: string }
>;

export interface ToolCallResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** Placeholder id for "whatever model the Codex login defaults to". It's
 *  resolved from model/list on each turn, never sent as is: Codex would fall
 *  back to config.toml's model. Keep in sync with modelSettings.ts. */
export const CODEX_DEFAULT_MODEL_ID = "codex-default";

/** Features that would add tools or context OpenNetOps doesn't want. Set as
 *  `-c features.<name>=false` rather than `--disable <name>`: an unknown
 *  feature (renamed or removed in another Codex version) is then a warning,
 *  not a startup error. */
const DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "shell_snapshot",
  "apps",
  "plugins",
  "remote_plugin",
  "hooks",
  "image_generation",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "browser_annotation_api",
  "computer_use",
  "in_app_browser",
  "in_app_chat",
  "in_app_local_automation",
  "in_app_voice",
  "in_app_dictation",
  "goals",
  "memories",
  "multi_agent",
  "multi_agent_v2",
  "collaboration_modes",
  "skill_search",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "sleep_tool",
  "mentions_v2",
  "deferred_tool_world_state",
  "incremental_tools",
  "incremental_tools_legacy",
  "incremental_tools_legacy_gcp",
  "tool_call_mcp_elicitation",
];

/** Folder Codex runs in. Nothing in it is read: the agent gets no file
 *  tools, and an empty cwd means no project AGENTS.md either. */
function workspaceDir(): string {
  const dir = join(app.getPath("userData"), "codex-workspace");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Names of the MCP servers the user's Codex config would start. */
function configuredMcpServers(cli: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(cli, ["mcp", "list", "--json"], { timeout: 15_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        console.warn("[codex] mcp list failed:", err.message);
        return resolve([]);
      }
      try {
        const list = JSON.parse(stdout) as Array<{ name?: unknown }>;
        resolve(list.flatMap((s) => (typeof s.name === "string" ? [s.name] : [])));
      } catch {
        resolve([]);
      }
    });
  });
}

/** The `-c` override that replaces MCP server `name` with a disabled stub.
 *  Only setting `enabled=false` isn't enough: for a server a plugin defines,
 *  that creates an entry with no transport, which Codex rejects at startup.
 *  The name must be a bare TOML key: Codex's `-c` takes quotes in a dotted
 *  path literally, so `mcp_servers."x"` would add a server named `"x"` and
 *  leave `x` running. Null when the name can't be written as one. */
export function mcpDisableArg(name: string): string | null {
  return /^[A-Za-z0-9_-]+$/.test(name) ? `mcp_servers.${name}={command="true",enabled=false}` : null;
}

export async function isolationArgs(cli: string): Promise<string[]> {
  const args: string[] = [];
  for (const f of DISABLED_FEATURES) args.push("-c", `features.${f}=false`);
  for (const name of await configuredMcpServers(cli)) {
    const arg = mcpDisableArg(name);
    // Fail closed: a server that can't be turned off would hand the model
    // tools outside OpenNetOps' approvals.
    if (!arg) {
      throw new Error(
        `Codex has an MCP server named "${name}" that OpenNetOps can't switch off for its threads. ` +
          "Rename or remove it in ~/.codex/config.toml to use Codex here.",
      );
    }
    args.push("-c", arg);
  }
  args.push("-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"');
  return args;
}

/** Our levels → Codex reasoning efforts. The renderer only offers levels the
 *  model lists (reasoningSupport), so they pass through; "off" is "none". */
export function effortFor(level: ThinkingLevel): string {
  return level === "off" ? "none" : level;
}

// ---------------- JSON-RPC client ----------------

type RpcId = number | string;

interface RpcMessage {
  id?: RpcId;
  method?: string;
  params?: Record<string, any>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One `codex app-server` process. Newline-delimited JSON-RPC 2.0 without the
 *  "jsonrpc" field, as app-server speaks it. */
class AppServer {
  private nextId = 1;
  private pending = new Map<RpcId, { resolve(v: any): void; reject(e: Error): void }>();
  private exited = false;
  readonly ready: Promise<void>;

  constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    readonly cli: string,
    private readonly onNotification: (method: string, params: Record<string, any>) => void,
    private readonly onRequest: (server: AppServer, id: RpcId, method: string, params: Record<string, any>) => void,
    private readonly onExit: (server: AppServer, error: string | null) => void,
  ) {
    const lines = createInterface({ input: proc.stdout });
    lines.on("line", (line) => this.onLine(line));
    proc.stderr.on("data", (d: Buffer) => {
      const text = d.toString().trimEnd();
      if (text) console.warn(`[codex] ${text}`);
    });
    proc.on("error", (e) => this.handleExit(e.message));
    proc.on("exit", (code, signal) => this.handleExit(code === 0 || signal === "SIGTERM" ? null : `exit ${code ?? signal}`));
    this.ready = this.request("initialize", {
      clientInfo: { name: "opennetops", title: "OpenNetOps", version: app.getVersion() },
      capabilities: { experimentalApi: true },
    }).then(() => this.notify("initialized"));
  }

  get alive(): boolean {
    return !this.exited;
  }

  private onLine(line: string): void {
    let m: RpcMessage;
    try {
      m = JSON.parse(line) as RpcMessage;
    } catch {
      console.warn("[codex] unparseable line from app-server:", line.slice(0, 200));
      return;
    }
    if (m.method && m.id !== undefined) {
      this.onRequest(this, m.id, m.method, m.params ?? {});
    } else if (m.method) {
      this.onNotification(m.method, m.params ?? {});
    } else if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || `app-server error ${m.error.code}`));
      else p.resolve(m.result);
    }
  }

  private write(m: RpcMessage): void {
    if (this.exited) throw new Error("Codex isn't running.");
    this.proc.stdin.write(`${JSON.stringify(m)}\n`);
  }

  request<T = any>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.write({ id, method, params: params as Record<string, any> });
      } catch (e) {
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  notify(method: string, params?: unknown): void {
    this.write({ method, ...(params === undefined ? {} : { params: params as Record<string, any> }) });
  }

  respond(id: RpcId, result: unknown): void {
    if (!this.exited) this.write({ id, result });
  }

  respondError(id: RpcId, message: string): void {
    if (!this.exited) this.write({ id, error: { code: -32601, message } });
  }

  private handleExit(error: string | null): void {
    if (this.exited) return;
    this.exited = true;
    const e = new Error(error ? `Codex exited: ${error}` : "Codex exited.");
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    this.onExit(this, error);
  }

  stop(): void {
    if (this.exited) return;
    this.proc.stdin.end();
    this.proc.kill();
  }
}

let server: AppServer | null = null;
let starting: Promise<AppServer> | null = null;

/** The shared app-server, started on first use and again after it exits. */
async function getServer(): Promise<AppServer> {
  if (server?.alive) return server;
  starting ??= (async () => {
    try {
      const cli = await requireCodexCli();
      const args = ["app-server", ...(await isolationArgs(cli))];
      const proc = spawn(cli, args, {
        cwd: workspaceDir(),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      const s = new AppServer(proc, cli, onNotification, onServerRequest, onServerExit);
      await s.ready;
      server = s;
      return s;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

function onServerExit(s: AppServer, error: string | null): void {
  if (server !== s) return;
  server = null;
  for (const session of sessions.values()) session.onServerExit(error);
}

// ---------------- chat → thread mapping ----------------

function threadsFilePath(): string {
  return join(app.getPath("userData"), "codex-threads.json");
}

function readThreadMap(): Record<string, string> {
  try {
    const p = threadsFilePath();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
    ) as Record<string, string>;
  } catch (e) {
    console.warn("[codex] failed to read codex-threads.json:", e);
    return {};
  }
}

function writeThreadId(key: string, threadId: string | null): void {
  const map = readThreadMap();
  if (threadId) map[key] = threadId;
  else delete map[key];
  const p = threadsFilePath();
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(map, null, 2), "utf-8");
  renameSync(tmp, p);
}

// ---------------- model catalog ----------------

interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
  defaultReasoningEffort: string | null;
  inputModalities: string[];
  isDefault: boolean;
}

let modelCache: { fetchedAt: number; models: CodexModel[] } | null = null;

async function listModels(force: boolean): Promise<CodexModel[]> {
  if (!force && modelCache) return modelCache.models;
  const s = await getServer();
  const models: CodexModel[] = [];
  let cursor: string | null = null;
  do {
    const page: { data: CodexModel[]; nextCursor: string | null } = await s.request("model/list", {
      includeHidden: false,
      ...(cursor ? { cursor } : {}),
    });
    models.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  modelCache = { fetchedAt: Date.now(), models };
  return models;
}

export function toCatalogModel(m: CodexModel): CatalogModel {
  const efforts = m.supportedReasoningEfforts.map((e) => e.reasoningEffort);
  return {
    id: m.model,
    name: m.displayName,
    created: 0,
    // Codex reports the window per turn (thread/tokenUsage/updated).
    contextLength: null,
    maxOutput: null,
    reasoning: efforts.length > 0,
    reasoningEfforts: efforts.length ? efforts : null,
    reasoningDefault: m.defaultReasoningEffort,
    reasoningMandatory: !efforts.includes("none"),
    reasoningDefaultEnabled: true,
    vision: m.inputModalities.includes("image"),
    // No per-token prices: on a ChatGPT plan usage is covered by the plan.
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
  };
}

/** Models the user's Codex login can use, straight from app-server. */
export async function codexCatalog(force: boolean): Promise<{ fetchedAt: number; models: CatalogModel[] }> {
  const status = await codexCliStatus();
  if (status.state !== "ok") return { fetchedAt: 0, models: [] };
  try {
    const models = await listModels(force);
    return { fetchedAt: modelCache?.fetchedAt ?? Date.now(), models: models.map(toCatalogModel) };
  } catch (e) {
    console.warn("[codex] model/list failed:", e);
    return modelCache
      ? { fetchedAt: modelCache.fetchedAt, models: modelCache.models.map(toCatalogModel) }
      : { fetchedAt: 0, models: [] };
  }
}

/** The slug to send for `id`: the account's default model for the
 *  placeholder id. */
async function resolveModel(id: string): Promise<string> {
  if (id !== CODEX_DEFAULT_MODEL_ID) return id;
  const models = await listModels(false);
  const def = models.find((m) => m.isDefault) ?? models[0];
  if (!def) throw new Error("Codex didn't list any models for this account.");
  return def.model;
}

// ---------------- sessions ----------------

/** Server requests Codex shouldn't send under approvalPolicy "never" with no
 *  shell or file tools; answered with a refusal if they come anyway. */
const DECLINE: Record<string, unknown> = {
  "item/commandExecution/requestApproval": { decision: "decline" },
  "item/fileChange/requestApproval": { decision: "decline" },
  execCommandApproval: { decision: { denied: { rejection: "OpenNetOps gives Codex no shell." } } },
  applyPatchApproval: { decision: { denied: { rejection: "OpenNetOps gives Codex no file access." } } },
  "item/tool/requestUserInput": { answers: {} },
  "mcpServer/elicitation/request": { action: "decline", content: null, _meta: null },
};

class CodexSession {
  private threadId: string | null;
  /** The app-server that has this thread loaded (started or resumed). */
  private loadedOn: AppServer | null = null;
  private loading: Promise<{ server: AppServer; threadId: string; resumed: boolean }> | null = null;
  private activeTurnId: string | null = null;
  private pendingTools = new Map<string, { server: AppServer; id: RpcId }>();
  private closed = false;
  /** Set once a thread has loaded; a later reload follows a Codex restart. */
  private everLoaded = false;

  constructor(
    private readonly req: StartRequest,
    private readonly sender: WebContents,
    threadId: string | null,
  ) {
    this.threadId = threadId;
  }

  get key(): string {
    return this.req.key;
  }

  get thread(): string | null {
    return this.threadId;
  }

  emit(channel: string, ...args: unknown[]): void {
    if (!this.sender.isDestroyed()) this.sender.send(channel, this.req.key, ...args);
  }

  /** Start or resume this chat's thread on the current app-server.
   *  `resumed` is false when a new thread had to be started. */
  async ensureThread(): Promise<{ server: AppServer; threadId: string; resumed: boolean }> {
    const s = await getServer();
    if (this.closed) throw new Error("The Codex session was closed.");
    if (this.loadedOn === s && this.threadId) return { server: s, threadId: this.threadId, resumed: true };
    this.loading ??= this.load(s).finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(s: AppServer): Promise<{ server: AppServer; threadId: string; resumed: boolean }> {
    const model = await resolveModel(this.req.model);
    const common = {
      model,
      cwd: workspaceDir(),
      approvalPolicy: "never",
      sandbox: "read-only",
      baseInstructions: this.req.systemPrompt,
      serviceName: "opennetops",
    };
    if (this.threadId) {
      try {
        await s.request("thread/resume", { threadId: this.threadId, ...common, excludeTurns: true });
        this.loadedOn = s;
        this.everLoaded = true;
        return { server: s, threadId: this.threadId, resumed: true };
      } catch (e) {
        // Gone from ~/.codex (deleted, or another machine): start over. A
        // reload mid-chat (after Codex restarted) tells the renderer, which
        // then replays the conversation into the new thread.
        console.warn(`[codex] resume of ${this.threadId} failed, starting a new thread:`, e);
        if (this.everLoaded) this.emit("codex:threadReset");
      }
    }
    const started = await s.request<{ thread: { id: string } }>("thread/start", {
      ...common,
      dynamicTools: this.req.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        inputSchema: t.parameters,
      })),
    });
    this.threadId = started.thread.id;
    registerThread(this.threadId, this);
    writeThreadId(this.req.key, this.threadId);
    this.loadedOn = s;
    this.everLoaded = true;
    return { server: s, threadId: this.threadId, resumed: false };
  }

  async send(clientId: string, input: UserContent): Promise<void> {
    const { server: s, threadId } = await this.ensureThread();
    if (this.activeTurnId) {
      await s.request("turn/steer", { threadId, input, clientUserMessageId: clientId, expectedTurnId: this.activeTurnId });
      return;
    }
    const model = await resolveModel(this.req.model);
    const res = await s.request<{ turn: { id: string } }>("turn/start", {
      threadId,
      input,
      clientUserMessageId: clientId,
      model,
      effort: effortFor(this.req.thinkingLevel),
    });
    this.activeTurnId ??= res.turn.id;
  }

  /** Ask Codex to compact the thread's context (its /compact). */
  async compact(): Promise<void> {
    const { server: s, threadId } = await this.ensureThread();
    await s.request("thread/compact/start", { threadId });
  }

  onNotification(method: string, params: Record<string, any>): void {
    if (method === "turn/started") this.activeTurnId = params.turn?.id ?? this.activeTurnId;
    if (method === "turn/completed" && params.turn?.id === this.activeTurnId) {
      this.activeTurnId = null;
      this.failPendingTools("The turn ended before the tool finished.");
    }
    this.emit("codex:event", method, params);
  }

  onToolCall(server: AppServer, id: RpcId, params: Record<string, any>): void {
    const callId = `${String(id)}:${params.callId ?? ""}`;
    this.pendingTools.set(callId, { server, id });
    this.emit("codex:toolCall", {
      callId,
      toolCallId: String(params.callId ?? callId),
      name: String(params.tool ?? ""),
      args: params.arguments ?? {},
    });
  }

  resolveTool(callId: string, result: ToolCallResult): void {
    const pending = this.pendingTools.get(callId);
    if (!pending) return;
    this.pendingTools.delete(callId);
    pending.server.respond(pending.id, {
      success: !result.isError,
      contentItems: result.content.map((c) =>
        c.type === "text"
          ? { type: "inputText", text: c.text }
          : { type: "inputImage", imageUrl: `data:${c.mimeType};base64,${c.data}` },
      ),
    });
  }

  private failPendingTools(text: string): void {
    for (const callId of [...this.pendingTools.keys()]) {
      this.resolveTool(callId, { content: [{ type: "text", text }], isError: true });
    }
  }

  async interrupt(): Promise<void> {
    this.failPendingTools("Stopped by the user.");
    const turnId = this.activeTurnId;
    if (!turnId || !this.threadId || !this.loadedOn?.alive) return;
    await this.loadedOn
      .request("turn/interrupt", { threadId: this.threadId, turnId })
      .catch((e) => console.warn("[codex] interrupt failed:", e));
  }

  /** Model and effort are sent with each turn, so nothing restarts. */
  configure(config: SessionConfig): void {
    this.req.model = config.model;
    this.req.thinkingLevel = config.thinkingLevel;
  }

  onServerExit(error: string | null): void {
    this.loadedOn = null;
    this.activeTurnId = null;
    this.pendingTools.clear();
    this.emit("codex:closed", error);
  }

  close(): void {
    this.closed = true;
    this.failPendingTools("The session was closed.");
    if (this.threadId && this.loadedOn?.alive) {
      void this.loadedOn.request("thread/unsubscribe", { threadId: this.threadId }).catch(() => {});
    }
    if (this.threadId) unregisterThread(this.threadId, this);
    this.loadedOn = null;
  }
}

const sessions = new Map<string, CodexSession>();
const byThread = new Map<string, CodexSession>();

function registerThread(threadId: string, s: CodexSession): void {
  byThread.set(threadId, s);
}

function unregisterThread(threadId: string, s: CodexSession): void {
  if (byThread.get(threadId) === s) byThread.delete(threadId);
}

/** Text collectors for one-shot completions, by thread. */
const completions = new Map<string, (method: string, params: Record<string, any>) => void>();

function onNotification(method: string, params: Record<string, any>): void {
  const threadId = typeof params.threadId === "string" ? params.threadId : null;
  if (!threadId) return;
  completions.get(threadId)?.(method, params);
  byThread.get(threadId)?.onNotification(method, params);
}

function onServerRequest(s: AppServer, id: RpcId, method: string, params: Record<string, any>): void {
  const threadId = typeof params.threadId === "string" ? params.threadId : null;
  const session = threadId ? byThread.get(threadId) : undefined;
  if (method === "item/tool/call") {
    if (session) session.onToolCall(s, id, params);
    else s.respond(id, { success: false, contentItems: [{ type: "inputText", text: "No OpenNetOps chat is attached to this thread." }] });
    return;
  }
  if (method in DECLINE) {
    console.warn(`[codex] declined unexpected ${method}`);
    s.respond(id, DECLINE[method]);
    return;
  }
  s.respondError(id, `OpenNetOps doesn't handle ${method}`);
}

// ---------------- one-shot completions (titles, summaries) ----------------

export interface CompleteRequest {
  system: string;
  user: string;
}

async function complete(
  req: CompleteRequest,
): Promise<{ text: string; usage: { input: number; output: number; cost: number } } | null> {
  const status = await codexCliStatus();
  if (status.state !== "ok") return null;
  let threadId: string | null = null;
  try {
    const s = await getServer();
    const model = await resolveModel(CODEX_DEFAULT_MODEL_ID);
    const started = await s.request<{ thread: { id: string } }>("thread/start", {
      model,
      cwd: workspaceDir(),
      approvalPolicy: "never",
      sandbox: "read-only",
      baseInstructions: req.system,
      serviceName: "opennetops",
      ephemeral: true,
    });
    const id = started.thread.id;
    threadId = id;
    const done = new Promise<{ text: string; input: number; output: number } | null>((resolve) => {
      let text = "";
      let input = 0;
      let output = 0;
      completions.set(id, (method, params) => {
        if (method === "item/completed" && params.item?.type === "agentMessage") text = params.item.text ?? text;
        else if (method === "thread/tokenUsage/updated") {
          input = params.tokenUsage?.total?.inputTokens ?? input;
          output = params.tokenUsage?.total?.outputTokens ?? output;
        } else if (method === "turn/completed") {
          resolve(params.turn?.status === "completed" && text.trim() ? { text: text.trim(), input, output } : null);
        }
      });
    });
    // Codex tends to answer the text as a chat message rather than follow
    // base instructions alone, so the task goes in the message as well.
    const text = `${req.system}\n\n<input>\n${req.user}\n</input>`;
    await s.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text, text_elements: [] }],
      model,
      effort: "low",
    });
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 60_000));
    const result = await Promise.race([done, timeout]);
    if (!result) return null;
    return { text: result.text, usage: { input: result.input, output: result.output, cost: 0 } };
  } catch (e) {
    console.warn("[codex] complete failed:", e);
    return null;
  } finally {
    if (threadId) {
      completions.delete(threadId);
      void server?.request("thread/unsubscribe", { threadId }).catch(() => {});
    }
  }
}

// ---------------- IPC ----------------

export function registerCodexIpc(): void {
  /** Set up the chat's session and load its thread, so the renderer knows
   *  whether Codex still has the conversation before the first message. */
  ipcMain.handle("codex:start", async (e, req: StartRequest): Promise<{ resumed: boolean }> => {
    sessions.get(req.key)?.close();
    const threadId = readThreadMap()[req.key] ?? null;
    const session = new CodexSession(req, e.sender, threadId);
    sessions.set(req.key, session);
    if (threadId) registerThread(threadId, session);
    const { resumed } = await session.ensureThread();
    return { resumed };
  });

  ipcMain.handle("codex:send", async (_e, key: string, clientId: string, input: UserContent) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Codex session ${key}`);
    await s.send(clientId, input);
  });

  ipcMain.handle("codex:compact", async (_e, key: string) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Codex session ${key}`);
    await s.compact();
  });

  ipcMain.handle("codex:cliStatus", (_e, force: unknown) => codexCliStatus(force === true));

  /** Forget a picked executable and go back to auto-detection. A specific
   *  path can only come from main's own file dialog (codex:pickCliPath). */
  ipcMain.handle("codex:useAutoDetect", async (): Promise<CodexCliStatus> => {
    writeConfiguredPath(null);
    restartServer();
    return codexCliStatus(true);
  });

  ipcMain.handle("codex:pickCliPath", async (e): Promise<CodexCliStatus | null> => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: OpenDialogOptions = {
      title: "Locate the Codex executable",
      properties: ["openFile"],
      filters:
        process.platform === "win32"
          ? [{ name: "Codex", extensions: ["exe", "cmd"] }]
          : [{ name: "All files", extensions: ["*"] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths[0]) return null;
    writeConfiguredPath(pathToStore(result.filePaths[0]));
    restartServer();
    return codexCliStatus(true);
  });

  ipcMain.handle("codex:interrupt", async (_e, key: string) => {
    await sessions.get(key)?.interrupt();
  });

  ipcMain.handle("codex:configure", (_e, key: string, config: SessionConfig) => {
    sessions.get(key)?.configure(config);
  });

  ipcMain.handle("codex:close", (_e, key: string) => {
    sessions.get(key)?.close();
    sessions.delete(key);
  });

  ipcMain.handle("codex:toolResult", (_e, key: string, callId: string, result: ToolCallResult) => {
    sessions.get(key)?.resolveTool(callId, result);
  });

  ipcMain.handle("codex:complete", (_e, req: CompleteRequest) => complete(req));
}

/** Drop the running app-server (a different executable was picked). */
function restartServer(): void {
  modelCache = null;
  server?.stop();
}

export function stopAllCodexSessions(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
  server?.stop();
  server = null;
}
