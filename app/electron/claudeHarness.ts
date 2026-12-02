// Claude Code harness for the agent, via the Claude Agent SDK.
//
// The SDK spawns the Claude Code CLI as a subprocess, so it has to live in
// main, not the renderer. Everything that touches the canvas or the device
// sidecar still runs in the renderer, though: the existing pi AgentTools in
// src/agent/tools.ts (approvals, vault unlock, Zustand store edits). This
// module bridges the two:
//
//   renderer ClaudeAgent ──claude:start/send──▶ ClaudeSession (query())
//   renderer ◀──claude:event (raw SDKMessage)── ClaudeSession
//   Claude Code ─MCP tool call─▶ in-process SDK MCP server ─claude:toolCall─▶
//   renderer runs the AgentTool ─claude:toolResult─▶ MCP tool result
//
// No separate MCP server process is needed: createSdkMcpServer() runs the
// "opennetops" server inside main, and its handlers forward over IPC.
//
// The CLI itself isn't shipped with OpenNetOps. Every query runs the user's
// own Claude Code install (found by claudeCli.ts), signed in with their own
// account or API key; without one, Claude threads can't run.
//
// Isolation matters here. Claude Code would otherwise load the user's
// ~/.claude settings, CLAUDE.md, skills, plugins and claude.ai connectors
// into every OpenNetOps turn (in testing that was ~170k extra cached tokens
// per request). OpenNetOps sessions get none of that, and no built-in tools
// (Bash, Read, Edit...) either, only the opennetops MCP tools.

import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import { claudeCliStatus, pathToStore, requireClaudeCli, writeConfiguredPath, type ClaudeCliStatus } from "./claudeCli";
import {
  createSdkMcpServer,
  getSessionInfo,
  query,
  tool,
  type ModelInfo,
  type Options,
  type Query,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { CatalogModel } from "../src/types/api";
import type { ThinkingLevel } from "../src/types/api";

const MCP_SERVER = "opennetops";

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface SessionConfig {
  model: string;
  thinkingLevel: ThinkingLevel;
}

export interface StartRequest extends SessionConfig {
  /** Chat session id (a UUID). Doubles as the Claude Code session id, so a
   *  chat resumes its Claude transcript across app restarts. */
  key: string;
  systemPrompt: string;
  tools: ToolSpec[];
}

/** Anthropic content blocks for one user message (text + base64 images). */
export type UserContent = Array<
  | { type: "text"; text: string }
  | {
      type: "image";
      source: {
        type: "base64";
        media_type: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
        data: string;
      };
    }
>;

export interface ToolCallResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** Folder Claude Code runs in. Sessions are stored per cwd, and nothing in
 *  it is ever read: OpenNetOps gives the agent no file tools. */
function workspaceDir(): string {
  const dir = join(app.getPath("userData"), "claude-workspace");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Options shared by every query OpenNetOps makes: no user settings, no
 *  skills/plugins/connectors, no built-in tools. */
function isolatedOptions(cli: string): Options {
  return {
    cwd: workspaceDir(),
    settingSources: [],
    strictMcpConfig: true,
    skills: [],
    plugins: [],
    tools: [],
    // The user's own install (claudeCli.ts); OpenNetOps doesn't ship one.
    pathToClaudeCodeExecutable: cli,
    env: {
      ...process.env,
      ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      CLAUDE_AGENT_SDK_CLIENT_APP: `opennetops/${app.getVersion()}`,
    },
    stderr: (data) => console.warn(`[claude] ${data.trimEnd()}`),
  };
}

/** Our levels → Claude Code's thinking/effort options. "minimal" has no
 *  Claude equivalent and maps to "low". */
function thinkingOptions(level: ThinkingLevel): Pick<Options, "thinking" | "effort"> {
  if (level === "off") return { thinking: { type: "disabled" } };
  const effort = level === "minimal" ? "low" : level;
  return { thinking: { type: "adaptive" }, effort };
}

/** JSON Schema from TypeBox → Zod raw shape, which is what the SDK's tool()
 *  takes. TypeBox 1.x tags schemas with "~kind"-style keys; drop those. */
function zodShape(schema: Record<string, unknown>) {
  const clean = JSON.parse(
    JSON.stringify(schema, (k, v) => (k.startsWith("~") ? undefined : v)),
  ) as Parameters<typeof z.fromJSONSchema>[0];
  const parsed = z.fromJSONSchema(clean);
  if (!(parsed instanceof z.ZodObject)) {
    throw new Error("tool parameters must be a JSON Schema object");
  }
  return parsed.shape;
}

/** A pushable async queue: the streaming-input prompt for query(). It stays
 *  open for the life of the session, which is what lets messages sent
 *  mid-run fold into the running turn (steering). */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  push(m: SDKUserMessage): void {
    this.items.push(m);
    this.wake?.();
  }

  close(): void {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    for (;;) {
      while (this.items.length > 0) yield this.items.shift()!;
      if (this.closed) return;
      await new Promise<void>((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

class ClaudeSession {
  private q: Query | null = null;
  private input: InputQueue | null = null;
  private pendingTools = new Map<string, (r: ToolCallResult) => void>();
  /** True once this chat has a Claude Code transcript on disk to resume. */
  private hasTranscript = false;
  /** Set by close(): the session is gone and must never start a CLI again. */
  private closed = false;

  constructor(
    private readonly req: StartRequest,
    private readonly sender: WebContents,
    resumable: boolean,
  ) {
    this.hasTranscript = resumable;
  }

  get key(): string {
    return this.req.key;
  }

  private emit(channel: string, ...args: unknown[]): void {
    if (!this.sender.isDestroyed()) this.sender.send(channel, this.req.key, ...args);
  }

  /** Start the CLI subprocess on first use (and again after reconfigure). */
  private ensureRunning(cli: string): void {
    if (this.q) return;
    const input = new InputQueue();
    const server = createSdkMcpServer({
      name: MCP_SERVER,
      version: app.getVersion(),
      tools: this.req.tools.map((spec) =>
        tool(spec.name, spec.description, zodShape(spec.parameters), (args) =>
          this.callRendererTool(spec.name, args),
        ),
      ),
    });
    const q = query({
      prompt: input,
      options: {
        ...isolatedOptions(cli),
        ...thinkingOptions(this.req.thinkingLevel),
        model: this.req.model,
        systemPrompt: this.req.systemPrompt,
        mcpServers: { [MCP_SERVER]: server },
        // Approvals happen in the renderer's own UI (tools.ts), so every
        // opennetops tool is pre-allowed here and nothing else exists.
        allowedTools: [`mcp__${MCP_SERVER}`],
        permissionMode: "dontAsk",
        includePartialMessages: true,
        ...(this.hasTranscript ? { resume: this.req.key } : { sessionId: this.req.key }),
      },
    });
    this.q = q;
    this.input = input;
    this.hasTranscript = true;
    void this.pump(q);
  }

  private async pump(q: Query): Promise<void> {
    try {
      for await (const m of q) this.emit("claude:event", m);
      if (this.q === q) this.emit("claude:closed", null);
    } catch (e) {
      // A deliberate stop (reconfigure/close) also lands here; only report
      // failures of the live query.
      if (this.q === q) this.emit("claude:closed", e instanceof Error ? e.message : String(e));
    } finally {
      if (this.q === q) {
        this.q = null;
        this.input = null;
      }
      this.failPendingTools("The session ended before the tool finished.");
    }
  }

  private callRendererTool(name: string, args: unknown): Promise<ToolCallResult> {
    const callId = randomUUID();
    return new Promise((resolve) => {
      this.pendingTools.set(callId, resolve);
      this.emit("claude:toolCall", { callId, name, args });
    });
  }

  resolveTool(callId: string, result: ToolCallResult): void {
    const resolve = this.pendingTools.get(callId);
    if (!resolve) return;
    this.pendingTools.delete(callId);
    resolve(result);
  }

  private failPendingTools(text: string): void {
    for (const resolve of this.pendingTools.values()) {
      resolve({ content: [{ type: "text", text }], isError: true });
    }
    this.pendingTools.clear();
  }

  async send(uuid: string, content: UserContent): Promise<void> {
    const cli = await requireClaudeCli();
    // The thread may have been closed while the CLI check ran; starting a
    // process now would leave it running with nothing tracking it.
    if (this.closed) throw new Error("The Claude session was closed.");
    this.ensureRunning(cli);
    this.input!.push({
      type: "user",
      uuid: uuid as SDKUserMessage["uuid"],
      parent_tool_use_id: null,
      message: { role: "user", content },
    });
  }

  async interrupt(): Promise<void> {
    this.failPendingTools("Stopped by the user.");
    await this.q?.interrupt().catch((e) => console.warn("[claude] interrupt failed:", e));
  }

  /** Model and thinking are fixed per CLI process here, so a change restarts
   *  it; the next send() resumes the same transcript under the new config. */
  configure(config: SessionConfig): void {
    if (config.model === this.req.model && config.thinkingLevel === this.req.thinkingLevel) return;
    this.req.model = config.model;
    this.req.thinkingLevel = config.thinkingLevel;
    this.stop();
  }

  /** Stop for good (thread closed or replaced, app quitting). */
  close(): void {
    this.closed = true;
    this.stop();
  }

  stop(): void {
    const q = this.q;
    this.q = null;
    this.input?.close();
    this.input = null;
    q?.close();
    this.failPendingTools("The session was closed.");
  }
}

const sessions = new Map<string, ClaudeSession>();

async function transcriptExists(key: string): Promise<boolean> {
  try {
    return (await getSessionInfo(key, { dir: workspaceDir() })) !== undefined;
  } catch {
    return false;
  }
}

// ---------------- model catalog ----------------

let modelCache: { fetchedAt: number; models: CatalogModel[] } | null = null;

/** Claude Code lists a family alias ("opus", "sonnet", ...) that always
 *  points at the newest version, then pinned ids ("claude-opus-4-8", ...) for
 *  older ones. The pinned ids are the legacy models. */
function isPinned(m: ModelInfo): boolean {
  return m.value.startsWith("claude-");
}

function toCatalogModel(m: ModelInfo): CatalogModel {
  const efforts = m.supportsEffort === false ? null : (m.supportedEffortLevels ?? null);
  // Newer Claude Code versions report this, but the SDK's ModelInfo type
  // doesn't declare it yet. false = the model always thinks, so the picker
  // must not offer "No reasoning".
  const thinkingOff = (m as ModelInfo & { supportsThinkingOff?: boolean }).supportsThinkingOff;
  return {
    id: m.value,
    name: m.displayName,
    created: 0,
    // Claude Code reports the real window per turn (result.modelUsage); the
    // renderer picks it up from there.
    contextLength: null,
    maxOutput: null,
    reasoning: !!efforts?.length,
    reasoningEfforts: efforts,
    reasoningDefault: null,
    reasoningMandatory: thinkingOff === false,
    reasoningDefaultEnabled: false,
    vision: true,
    // Spend comes from Claude Code's own accounting (result.total_cost_usd).
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
    legacy: isPinned(m),
  };
}

/** Models the user's Claude Code login can use, straight from the CLI. */
export async function claudeCatalog(force: boolean): Promise<{ fetchedAt: number; models: CatalogModel[] }> {
  if (!force && modelCache) return modelCache;
  const status = await claudeCliStatus();
  if (status.state !== "ok") return { fetchedAt: 0, models: [] };
  const idle = new InputQueue();
  const q = query({ prompt: idle, options: { ...isolatedOptions(status.path), persistSession: false } });
  try {
    const all = (await q.supportedModels()).filter((m) => m.value !== "default");
    // A pinned id an alias already points at would list the same model twice.
    const aliased = new Set(all.filter((m) => !isPinned(m)).map((m) => m.resolvedModel));
    const models = all.filter((m) => !(isPinned(m) && aliased.has(m.value)));
    modelCache = { fetchedAt: Date.now(), models: models.map(toCatalogModel) };
    return modelCache;
  } catch (e) {
    console.warn("[claude] supportedModels failed:", e);
    return modelCache ?? { fetchedAt: 0, models: [] };
  } finally {
    idle.close();
    q.close();
  }
}

// ---------------- one-shot completions (titles, summaries) ----------------

export interface CompleteRequest {
  system: string;
  user: string;
}

async function complete(
  req: CompleteRequest,
): Promise<{ text: string; usage: { input: number; output: number; cost: number } } | null> {
  const status = await claudeCliStatus();
  if (status.state !== "ok") return null;
  const q = query({
    prompt: req.user,
    options: {
      ...isolatedOptions(status.path),
      model: "haiku",
      systemPrompt: req.system,
      // Current Haiku can't turn thinking off ("disabled" is ignored), so
      // keep it as light as it goes.
      effort: "low",
      maxTurns: 1,
      persistSession: false,
    },
  });
  try {
    for await (const m of q) {
      if (m.type !== "result") continue;
      if (m.subtype !== "success" || !m.result.trim()) return null;
      const u = m.usage;
      return {
        text: m.result.trim(),
        usage: {
          input: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens,
          output: u.output_tokens,
          cost: m.total_cost_usd,
        },
      };
    }
    return null;
  } catch (e) {
    console.warn("[claude] complete failed:", e);
    return null;
  } finally {
    q.close();
  }
}

// ---------------- IPC ----------------

export function registerClaudeIpc(): void {
  ipcMain.handle("claude:start", async (e, req: StartRequest): Promise<{ resumed: boolean }> => {
    sessions.get(req.key)?.close();
    const resumed = await transcriptExists(req.key);
    sessions.set(req.key, new ClaudeSession(req, e.sender, resumed));
    return { resumed };
  });

  ipcMain.handle("claude:send", async (_e, key: string, uuid: string, content: UserContent) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Claude session ${key}`);
    await s.send(uuid, content);
  });

  ipcMain.handle("claude:cliStatus", (_e, force: unknown) => claudeCliStatus(force === true));

  /** Forget a picked executable and go back to auto-detection. A specific
   *  path can only come from main's own file dialog (claude:pickCliPath):
   *  main runs whatever is stored, so the renderer must not be able to name
   *  an arbitrary file. */
  ipcMain.handle("claude:useAutoDetect", async (): Promise<ClaudeCliStatus> => {
    await writeConfiguredPath(null);
    modelCache = null;
    return claudeCliStatus(true);
  });

  ipcMain.handle("claude:pickCliPath", async (e): Promise<ClaudeCliStatus | null> => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: OpenDialogOptions = {
      title: "Locate the Claude Code executable",
      properties: ["openFile"],
      filters:
        process.platform === "win32"
          ? // claude.cmd is npm's shim; it's stored as the binary it launches.
            [{ name: "Claude Code", extensions: ["exe", "cmd"] }]
          : [{ name: "All files", extensions: ["*"] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths[0]) return null;
    await writeConfiguredPath(pathToStore(result.filePaths[0]));
    modelCache = null;
    return claudeCliStatus(true);
  });

  ipcMain.handle("claude:interrupt", async (_e, key: string) => {
    await sessions.get(key)?.interrupt();
  });

  ipcMain.handle("claude:configure", (_e, key: string, config: SessionConfig) => {
    sessions.get(key)?.configure(config);
  });

  ipcMain.handle("claude:close", (_e, key: string) => {
    sessions.get(key)?.close();
    sessions.delete(key);
  });

  ipcMain.handle("claude:toolResult", (_e, key: string, callId: string, result: ToolCallResult) => {
    sessions.get(key)?.resolveTool(callId, result);
  });

  ipcMain.handle("claude:complete", (_e, req: CompleteRequest) => complete(req));
}

export function stopAllClaudeSessions(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
}
