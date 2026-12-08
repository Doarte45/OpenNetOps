// Antigravity harness for the agent, via `agy acp` (Agent Client Protocol:
// JSON-RPC 2.0 over stdio).
//
// Same split as the Claude Code and Codex harnesses: the CLI runs in main,
// while the tools stay the renderer's own pi AgentTools (approvals, vault
// unlock, Zustand store edits). This module bridges the two:
//
//   renderer AntigravityAgent ─antigravity:start/send─▶ AgySession ─session/prompt─▶ agy
//   renderer ◀─antigravity:event (session/update)─ AgySession ◀─ agy
//   agy ─MCP tools/call (HTTP)─▶ McpBridge ─antigravity:toolCall─▶ renderer
//   renderer runs the AgentTool ─antigravity:toolResult─▶ MCP response
//
// ACP hands client tools to the agent as MCP servers, so main runs a small
// Streamable HTTP MCP endpoint on 127.0.0.1 (one route per chat, behind a
// random bearer token) and names it in session/new. One agy process serves
// every chat; ACP multiplexes sessions by id.
//
// The CLI isn't shipped with OpenNetOps: the user's own install (found by
// antigravityCli.ts) runs, signed in with their own Google account.
//
// Isolation. agy has no setting that removes its built-in tools (shell, file
// read/write/edit, web search, subagents and the browser behind them,
// schedules, swarm, workflows): probes showed permission rules in its
// settings.json are not applied over ACP, write_file writes anywhere without
// asking, and `_meta.antigravity.disabledTools` doesn't remove them either.
// Two things do hold, both verified against files on disk, a local HTTP
// request log and the process tree:
//   1. A private GEMINI_HOME (as T3 Code does): none of the user's ~/.gemini
//      hooks, MCP servers, plugins, skills or settings load. agy still signs
//      in with the user's existing Antigravity login (OS keyring), or opens
//      a Google sign-in once.
//   2. A PreToolUse hook in the workspace's .agents/hooks.json that denies
//      every tool except mcp_opennetops_*. Denied calls never run, the model
//      is told why, and a hook that fails (crash, bad output) blocks too.
// The permission handler below is a second layer: it allows only our MCP
// tools as well.

import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { idMapStore } from "./harnessStores";
import { at, objAt, strAt, type Params } from "../src/lib/wire";
import { applyConfig, clearCatalogCache, noteCatalog, type NewSessionResult } from "./antigravityCatalog";
import type { CliCompleteRequest, CliStatus } from "../src/types/api";
import { agyCli } from "./antigravityCli";
import { complete, completions } from "./antigravityComplete";
import { bridge, type McpHost } from "./antigravityMcp";
import { paths } from "./antigravityProfile";
import { getServer, setServerHandlers, stopServer, type AcpServer } from "./antigravityServer";
import {
  TOOL_PREFIX,
  type RpcId,
  type SessionConfig,
  type StartRequest,
  type ToolCallResult,
  type ToolSpec,
  type UserContent,
} from "./antigravityTypes";

export { antigravityCatalog } from "./antigravityCatalog";

// ---------------- chat → session mapping ----------------

const sessionIds = idMapStore("antigravity-sessions.json", "antigravity");

// ---------------- sessions ----------------

/** A user message starting with "/" would run an agy slash command
 *  (/browser, /schedule, /goal...). Start it with a zero-width space so it
 *  reaches the model as text. */
export function neutralizeSlash(content: UserContent): UserContent {
  const i = content.findIndex((b) => b.type === "text");
  const first = content[i];
  if (i < 0 || first?.type !== "text" || !first.text.trimStart().startsWith("/")) return content;
  const out = [...content];
  out[i] = { type: "text", text: `​${first.text}` };
  return out;
}

/** Drop agy's own additions to our tools' arguments. */
export function cleanArgs(args: unknown): Params {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const { toolSummary: _summary, ...rest } = args as Params;
  return rest;
}

interface PendingTool {
  resolve(result: ToolCallResult): void;
}

class AgySession implements McpHost {
  private sessionId: string | null;
  /** The agy process that has this session loaded (created or resumed). */
  private loadedOn: AcpServer | null = null;
  private loading: Promise<{ server: AcpServer; sessionId: string; resumed: boolean }> | null = null;
  /** Config last applied to the loaded session. */
  private applied: string | null = null;
  private prompting = false;
  private closed = false;
  private everLoaded = false;
  private route: { entry: Params; unregister(): void } | null = null;
  private pendingTools = new Map<string, PendingTool>();
  /** ACP toolCallIds of permitted calls, by tool name, waiting for their MCP
   *  request (agy asks permission, then calls the MCP server). */
  private permitted = new Map<string, string[]>();

  constructor(
    private readonly req: StartRequest,
    private readonly sender: WebContents,
    sessionId: string | null,
  ) {
    this.sessionId = sessionId;
  }

  get key(): string {
    return this.req.key;
  }

  emit(channel: string, ...args: unknown[]): void {
    if (!this.sender.isDestroyed()) this.sender.send(channel, this.req.key, ...args);
  }

  // McpHost
  tools(): ToolSpec[] {
    return this.req.tools;
  }

  callTool(name: string, args: Params): Promise<ToolCallResult> {
    if (this.closed) return Promise.resolve({ content: [{ type: "text", text: "The thread was closed." }], isError: true });
    const queue = this.permitted.get(TOOL_PREFIX + name);
    const toolCallId = queue?.shift() ?? `mcp-${randomUUID()}`;
    const callId = randomUUID();
    return new Promise<ToolCallResult>((resolve) => {
      this.pendingTools.set(callId, { resolve });
      this.emit("antigravity:toolCall", { callId, toolCallId, name, args: cleanArgs(args) });
    });
  }

  resolveTool(callId: string, result: ToolCallResult): void {
    const pending = this.pendingTools.get(callId);
    if (!pending) return;
    this.pendingTools.delete(callId);
    pending.resolve(result);
  }

  private failPendingTools(text: string): void {
    for (const callId of [...this.pendingTools.keys()]) {
      this.resolveTool(callId, { content: [{ type: "text", text }], isError: true });
    }
    this.permitted.clear();
  }

  /** Create or resume this chat's agy session on the current process.
   *  `resumed` is false when a new session had to be created. */
  async ensureSession(): Promise<{ server: AcpServer; sessionId: string; resumed: boolean }> {
    const s = await getServer();
    if (this.closed) throw new Error("The Antigravity thread was closed.");
    if (this.loadedOn === s && this.sessionId) return { server: s, sessionId: this.sessionId, resumed: true };
    this.loading ??= this.load(s).finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(s: AcpServer): Promise<{ server: AcpServer; sessionId: string; resumed: boolean }> {
    this.route ??= bridge.register(this);
    const common = {
      cwd: paths().workspace,
      mcpServers: [this.route.entry],
      // agy keeps none of the appended prompt between processes, so it's sent
      // on resume too.
      _meta: { antigravity: { systemPrompt: { append: this.req.systemPrompt } } },
    };
    this.applied = null;
    if (this.sessionId) {
      try {
        registerSession(this.sessionId, this);
        const r = await s.request<NewSessionResult>("session/resume", { sessionId: this.sessionId, ...common });
        noteCatalog({ ...r, sessionId: this.sessionId });
        this.loadedOn = s;
        this.everLoaded = true;
        return { server: s, sessionId: this.sessionId, resumed: true };
      } catch (e) {
        // Gone (deleted, or another machine): start over. A reload mid-chat
        // (after agy restarted) tells the renderer, which then replays the
        // conversation into the new session.
        console.warn(`[antigravity] resume of ${this.sessionId} failed, starting a new session:`, e);
        unregisterSession(this.sessionId, this);
        if (this.everLoaded) this.emit("antigravity:reset");
      }
    }
    const r = await s.request<NewSessionResult>("session/new", common);
    noteCatalog(r);
    this.sessionId = r.sessionId;
    registerSession(r.sessionId, this);
    await sessionIds.set(this.req.key, r.sessionId);
    this.loadedOn = s;
    this.everLoaded = true;
    return { server: s, sessionId: r.sessionId, resumed: false };
  }

  /** Run one prompt turn. Resolves once agy accepted the config; the turn's
   *  end arrives as an `end` event. */
  async send(content: UserContent): Promise<void> {
    await this.prompt(neutralizeSlash(content));
  }

  /** Ask agy to compact the session's context (its /compact). */
  async compact(): Promise<void> {
    await this.prompt([{ type: "text", text: "/compact" }]);
  }

  private async prompt(content: UserContent): Promise<void> {
    if (this.prompting) throw new Error("Antigravity is already working on a turn.");
    this.prompting = true;
    try {
      const { server: s, sessionId } = await this.ensureSession();
      const want = JSON.stringify([this.req.model, this.req.thinkingLevel]);
      if (this.applied !== want) {
        await applyConfig(s, sessionId, this.req);
        this.applied = want;
      }
      // The turn is over before the renderer hears so: it may send the next
      // prompt as soon as it gets `end`.
      const done = () => {
        this.prompting = false;
        this.failPendingTools("The turn ended before the tool finished.");
      };
      s.request<{ stopReason?: string; usage?: unknown }>("session/prompt", { sessionId, prompt: content }).then(
        (r) => {
          done();
          this.emit("antigravity:event", "end", { stopReason: r?.stopReason ?? "end_turn", usage: r?.usage ?? null });
        },
        (e: Error) => {
          done();
          this.emit("antigravity:event", "error", { message: e.message });
        },
      );
    } catch (e) {
      this.prompting = false;
      throw e;
    }
  }

  onUpdate(update: Params): void {
    this.emit("antigravity:event", "update", update);
  }

  /** Allow our own MCP tools (the renderer runs its approvals inside them);
   *  refuse anything else. The hook gate already denies built-ins. */
  onPermission(server: AcpServer, id: RpcId, params: Params): void {
    const name = strAt(params, "toolCall", "name") ?? "";
    const options = permissionOptions(params);
    const ours = name.startsWith(TOOL_PREFIX) && !this.closed;
    if (ours) {
      const queue = this.permitted.get(name) ?? [];
      queue.push(strAt(params, "toolCall", "toolCallId") ?? "");
      this.permitted.set(name, queue);
    } else {
      console.warn(`[antigravity] refused permission for ${name || "an unnamed tool"}`);
    }
    const option =
      options.find((o) => o.kind === (ours ? "allow_once" : "reject_once")) ??
      options.find((o) => o.kind === (ours ? "allow_always" : "reject_always"));
    server.respond(id, option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } });
  }

  async interrupt(): Promise<void> {
    this.failPendingTools("Stopped by the user.");
    if (!this.prompting || !this.sessionId || !this.loadedOn?.alive) return;
    try {
      this.loadedOn.notify("session/cancel", { sessionId: this.sessionId });
    } catch (e) {
      console.warn("[antigravity] cancel failed:", e);
    }
  }

  /** Model and level are applied before the next turn. */
  configure(config: SessionConfig): void {
    this.req.model = config.model;
    this.req.thinkingLevel = config.thinkingLevel;
  }

  onServerExit(error: string | null): void {
    this.loadedOn = null;
    this.prompting = false;
    this.failPendingTools("Antigravity exited.");
    this.emit("antigravity:closed", error);
  }

  close(): void {
    this.closed = true;
    this.failPendingTools("The thread was closed.");
    if (this.sessionId && this.loadedOn?.alive) {
      if (this.prompting) {
        try {
          this.loadedOn.notify("session/cancel", { sessionId: this.sessionId });
        } catch {}
      }
      void this.loadedOn.request("session/close", { sessionId: this.sessionId }).catch(() => {});
    }
    if (this.sessionId) unregisterSession(this.sessionId, this);
    this.route?.unregister();
    this.route = null;
    this.loadedOn = null;
  }
}

const sessions = new Map<string, AgySession>();
const bySessionId = new Map<string, AgySession>();

setServerHandlers({
  notification: onNotification,
  request: onServerRequest,
  exit: (error) => {
    for (const session of sessions.values()) session.onServerExit(error);
  },
});

function registerSession(sessionId: string, s: AgySession): void {
  bySessionId.set(sessionId, s);
}

function unregisterSession(sessionId: string, s: AgySession): void {
  if (bySessionId.get(sessionId) === s) bySessionId.delete(sessionId);
}

/** The options of a session/request_permission request. */
function permissionOptions(params: Params): Array<{ optionId: string; kind: string }> {
  const options = at(params, "options");
  return Array.isArray(options)
    ? options.flatMap((o) => {
        const optionId = strAt(o, "optionId");
        const kind = strAt(o, "kind");
        return optionId && kind ? [{ optionId, kind }] : [];
      })
    : [];
}

function onNotification(method: string, params: Params): void {
  if (method !== "session/update") return;
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
  const update = objAt(params, "update");
  if (!sessionId || !update) return;
  completions.get(sessionId)?.(update);
  bySessionId.get(sessionId)?.onUpdate(update);
}

function onServerRequest(s: AcpServer, id: RpcId, method: string, params: Params): void {
  if (method === "session/request_permission") {
    const session = bySessionId.get(String(params.sessionId ?? ""));
    if (session) return session.onPermission(s, id, params);
    // A completion's session, or one no chat holds: nothing may run.
    const reject = permissionOptions(params).find((o) => o.kind === "reject_once");
    s.respond(id, reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } });
    return;
  }
  // OpenNetOps advertises no fs or terminal capability.
  s.respondError(id, `OpenNetOps doesn't handle ${method}`);
}

// ---------------- IPC ----------------

export function registerAntigravityIpc(): void {
  /** Set up the chat's session and load it, so the renderer knows whether
   *  agy still has the conversation before the first message. */
  ipcMain.handle("antigravity:start", async (e, req: StartRequest): Promise<{ resumed: boolean }> => {
    sessions.get(req.key)?.close();
    const sessionId = await sessionIds.get(req.key);
    const session = new AgySession(req, e.sender, sessionId);
    sessions.set(req.key, session);
    const { resumed } = await session.ensureSession();
    return { resumed };
  });

  ipcMain.handle("antigravity:send", async (_e, key: string, content: UserContent) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Antigravity thread ${key}`);
    await s.send(content);
  });

  ipcMain.handle("antigravity:compact", async (_e, key: string) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Antigravity thread ${key}`);
    await s.compact();
  });

  ipcMain.handle("antigravity:cliStatus", (_e, force: unknown) => agyCli.status(force === true));

  /** Forget a picked executable and go back to auto-detection. A specific
   *  path can only come from main's own file dialog. */
  ipcMain.handle("antigravity:useAutoDetect", async (): Promise<CliStatus> => {
    await agyCli.writeConfiguredPath(null);
    restartServer();
    return agyCli.status(true);
  });

  ipcMain.handle("antigravity:pickCliPath", async (e): Promise<CliStatus | null> => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: OpenDialogOptions = {
      title: "Locate the Antigravity CLI (agy)",
      properties: ["openFile"],
      filters:
        process.platform === "win32" ? [{ name: "agy", extensions: ["exe"] }] : [{ name: "All files", extensions: ["*"] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths[0]) return null;
    await agyCli.writeConfiguredPath(agyCli.pathToStore(result.filePaths[0]));
    restartServer();
    return agyCli.status(true);
  });

  ipcMain.handle("antigravity:interrupt", async (_e, key: string) => {
    await sessions.get(key)?.interrupt();
  });

  ipcMain.handle("antigravity:configure", (_e, key: string, config: SessionConfig) => {
    sessions.get(key)?.configure(config);
  });

  ipcMain.handle("antigravity:close", (_e, key: string) => {
    sessions.get(key)?.close();
    sessions.delete(key);
  });

  ipcMain.handle("antigravity:toolResult", (_e, key: string, callId: string, result: ToolCallResult) => {
    sessions.get(key)?.resolveTool(callId, result);
  });

  ipcMain.handle("antigravity:complete", (_e, req: CliCompleteRequest) => complete(req));
}

/** Drop the running agy process (a different executable was picked). */
function restartServer(): void {
  clearCatalogCache();
  stopServer();
}

export function stopAllAntigravitySessions(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
  stopServer();
  bridge.stop();
}
