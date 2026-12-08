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
// (codexIsolation.ts)
// turns those off for the app-server process; every turn names its model.
// Code mode stays on: on current models Codex calls client tools from its
// code-mode `exec`, so turning it off makes the dynamic tools unreachable.
// The thread's sandbox is read-only with no network.

import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import { idMapStore } from "./harnessStores";
import { strAt, type Params } from "../src/lib/wire";
import { clearModelCache, resolveModel } from "./codexCatalog";
import type { CliCompleteRequest, CliStatus } from "../src/types/api";
import { codexCli } from "./codexCli";
import { complete, completions } from "./codexComplete";
import { workspaceDir } from "./codexIsolation";
import { getServer, setServerHandlers, stopServer, type AppServer, type RpcId } from "./codexServer";
import type { ThinkingLevel } from "../src/types/api";

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Params;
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

/** Our levels → Codex reasoning efforts. The renderer only offers levels the
 *  model lists (reasoningSupport), so they pass through; "off" is "none". */
export function effortFor(level: ThinkingLevel): string {
  return level === "off" ? "none" : level;
}

// ---------------- chat → thread mapping ----------------

const threadIds = idMapStore("codex-threads.json", "codex");

// ---------------- sessions ----------------

/** Server requests Codex shouldn't send under approvalPolicy "never" with no
 *  shell or file tools; answered with a refusal if they come anyway. */
const DECLINE: Params = {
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
    if (this.closed) throw new Error("The Codex thread was closed.");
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
        if (this.everLoaded) this.emit("codex:reset");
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
    await threadIds.set(this.req.key, this.threadId);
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

  onNotification(method: string, params: Params): void {
    if (method === "turn/started") this.activeTurnId = strAt(params, "turn", "id") ?? this.activeTurnId;
    if (method === "turn/completed" && strAt(params, "turn", "id") === this.activeTurnId) {
      this.activeTurnId = null;
      this.failPendingTools("The turn ended before the tool finished.");
    }
    this.emit("codex:event", method, params);
  }

  onToolCall(server: AppServer, id: RpcId, params: Params): void {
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
    this.failPendingTools("The thread was closed.");
    if (this.threadId && this.loadedOn?.alive) {
      void this.loadedOn.request("thread/unsubscribe", { threadId: this.threadId }).catch(() => {});
    }
    if (this.threadId) unregisterThread(this.threadId, this);
    this.loadedOn = null;
  }
}

const sessions = new Map<string, CodexSession>();

setServerHandlers({
  notification: onNotification,
  request: onServerRequest,
  exit: (error) => {
    for (const session of sessions.values()) session.onServerExit(error);
  },
});
const byThread = new Map<string, CodexSession>();

function registerThread(threadId: string, s: CodexSession): void {
  byThread.set(threadId, s);
}

function unregisterThread(threadId: string, s: CodexSession): void {
  if (byThread.get(threadId) === s) byThread.delete(threadId);
}

function onNotification(method: string, params: Params): void {
  const threadId = typeof params.threadId === "string" ? params.threadId : null;
  if (!threadId) return;
  completions.get(threadId)?.(method, params);
  byThread.get(threadId)?.onNotification(method, params);
}

function onServerRequest(s: AppServer, id: RpcId, method: string, params: Params): void {
  const threadId = typeof params.threadId === "string" ? params.threadId : null;
  const session = threadId ? byThread.get(threadId) : undefined;
  if (method === "item/tool/call") {
    if (session) session.onToolCall(s, id, params);
    else s.respond(id, { success: false, contentItems: [{ type: "inputText", text: "No OpenNetOps thread is attached to this Codex thread." }] });
    return;
  }
  if (method in DECLINE) {
    console.warn(`[codex] declined unexpected ${method}`);
    s.respond(id, DECLINE[method]);
    return;
  }
  s.respondError(id, `OpenNetOps doesn't handle ${method}`);
}

export { codexCatalog } from "./codexCatalog";

// ---------------- IPC ----------------

export function registerCodexIpc(): void {
  /** Set up the chat's session and load its thread, so the renderer knows
   *  whether Codex still has the conversation before the first message. */
  ipcMain.handle("codex:start", async (e, req: StartRequest): Promise<{ resumed: boolean }> => {
    sessions.get(req.key)?.close();
    const threadId = await threadIds.get(req.key);
    const session = new CodexSession(req, e.sender, threadId);
    sessions.set(req.key, session);
    if (threadId) registerThread(threadId, session);
    const { resumed } = await session.ensureThread();
    return { resumed };
  });

  ipcMain.handle("codex:send", async (_e, key: string, clientId: string, input: UserContent) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Codex thread ${key}`);
    await s.send(clientId, input);
  });

  ipcMain.handle("codex:compact", async (_e, key: string) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Codex thread ${key}`);
    await s.compact();
  });

  ipcMain.handle("codex:cliStatus", (_e, force: unknown) => codexCli.status(force === true));

  /** Forget a picked executable and go back to auto-detection. A specific
   *  path can only come from main's own file dialog (codex:pickCliPath). */
  ipcMain.handle("codex:useAutoDetect", async (): Promise<CliStatus> => {
    await codexCli.writeConfiguredPath(null);
    restartServer();
    return codexCli.status(true);
  });

  ipcMain.handle("codex:pickCliPath", async (e): Promise<CliStatus | null> => {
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
    await codexCli.writeConfiguredPath(codexCli.pathToStore(result.filePaths[0]));
    restartServer();
    return codexCli.status(true);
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

  ipcMain.handle("codex:complete", (_e, req: CliCompleteRequest) => complete(req));
}

/** Drop the running app-server (a different executable was picked). */
function restartServer(): void {
  clearModelCache();
  stopServer();
}

export function stopAllCodexSessions(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
  stopServer();
}
