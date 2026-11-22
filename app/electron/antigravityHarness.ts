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

import { app, BrowserWindow, dialog, ipcMain, shell, type OpenDialogOptions, type WebContents } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { agyCliStatus, requireAgyCli, writeConfiguredPath, type AgyCliStatus } from "./antigravityCli";
import type { CatalogModel } from "./modelCatalog";
import type { ThinkingLevel } from "./modelSettings";

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface SessionConfig {
  /** A model family from the catalog ("gemini-3.8-flash"), or
   *  AGY_DEFAULT_MODEL_ID for the account's default. */
  model: string;
  thinkingLevel: ThinkingLevel;
}

export interface StartRequest extends SessionConfig {
  /** Chat session id. agy picks its own session ids, so main keeps the
   *  chat → session mapping (antigravity-sessions.json). */
  key: string;
  systemPrompt: string;
  tools: ToolSpec[];
}

/** One user message, already in ACP's ContentBlock shape. */
export type UserContent = Array<{ type: "text"; text: string } | { type: "image"; mimeType: string; data: string }>;

export interface ToolCallResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** Placeholder id for "whatever model agy defaults to". Resolved from the
 *  catalog before every turn and sent explicitly: agy would otherwise keep
 *  whatever the session last used. Keep in sync with modelSettings.ts. */
export const AGY_DEFAULT_MODEL_ID = "antigravity-default";

/** The MCP server name. agy exposes its tools as mcp_<server>_<tool>. */
export const MCP_SERVER = "opennetops";
export const TOOL_PREFIX = `mcp_${MCP_SERVER}_`;

/** Reasoning levels agy offers (its `thought_level` config option), in order. */
const AGY_LEVELS = ["low", "medium", "high", "xhigh"] as const;

/** Variables that would switch agy to another account or auth method, or
 *  that OpenNetOps sets itself (as T3 Code strips them). */
const REMOVED_ENV = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "BROWSER",
  "ELECTRON_RUN_AS_NODE",
]);

/** Printed by the BROWSER helper in front of the sign-in URL agy asks it to
 *  open; main opens the URL itself after checking it. */
const AUTH_URL_MARKER = "OPENNETOPS_AGY_AUTH_URL ";

// ---------------- private profile, workspace and hook gate ----------------

interface Paths {
  root: string;
  /** GEMINI_HOME / --gemini-dir. */
  profile: string;
  /** cwd of every session. Holds only the hook config. */
  workspace: string;
  bin: string;
}

function paths(): Paths {
  const root = join(app.getPath("userData"), "antigravity");
  return { root, profile: join(root, "profile"), workspace: join(root, "workspace"), bin: join(root, "bin") };
}

/** The gate agy runs before every tool call (PreToolUse hook). Allows only
 *  OpenNetOps' own MCP tools. */
export const GATE_SCRIPT = `// Written by OpenNetOps; rewritten on every start.
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  let name = "";
  try {
    name = String(JSON.parse(input).toolCall.name || "");
  } catch {}
  const ok = name.startsWith(${JSON.stringify(TOOL_PREFIX)});
  process.stdout.write(
    JSON.stringify(
      ok
        ? { decision: "allow" }
        : {
            decision: "deny",
            reason: "OpenNetOps only allows its own tools (${TOOL_PREFIX}*). Built-in tools are turned off here.",
          },
    ),
  );
});
`;

/** agy calls $BROWSER with the Google sign-in URL. This helper hands it to
 *  main instead of opening a browser itself. */
const BROWSER_SCRIPT = `process.stderr.write(${JSON.stringify(AUTH_URL_MARKER)} + JSON.stringify(process.argv[2] || "") + "\\n", () => process.exit(0));\n`;

/** Quote one argument for the shell that runs a hook (sh -c, or cmd /c). */
export function shellQuote(arg: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `"${arg.replace(/"/g, '""')}"`;
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

/** The hook command: the gate script on Electron's own binary running as
 *  Node, so OpenNetOps needs no separate Node install. */
export function hookCommand(execPath: string, script: string, platform: NodeJS.Platform = process.platform): string {
  const run = `${shellQuote(execPath, platform)} ${shellQuote(script, platform)}`;
  return platform === "win32" ? `set "ELECTRON_RUN_AS_NODE=1"&& ${run}` : `ELECTRON_RUN_AS_NODE=1 ${run}`;
}

export function hooksConfig(command: string): Record<string, unknown> {
  return {
    "opennetops-gate": {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 15 }] }],
    },
  };
}

/** The BROWSER value agy expands (%s is the URL). It splits the list on
 *  ":" (";" on Windows), so the paths must not contain that character. */
export function browserCommand(execPath: string, script: string, platform: NodeJS.Platform = process.platform): string {
  const cmd = `${shellQuote(execPath, platform)} ${shellQuote(script, platform)} %s`;
  if (cmd.includes(platform === "win32" ? ";" : ":")) {
    throw new Error("OpenNetOps' install path can't be used for Antigravity's sign-in helper.");
  }
  return cmd;
}

/** True when an agy config file would add hooks or MCP servers (it's in our
 *  private profile, which OpenNetOps never writes them to). */
export function configAddsSomething(text: string, key: "hooks" | "mcpServers"): boolean {
  if (!text.trim()) return false;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const inner = (key in parsed ? parsed[key] : parsed) as unknown;
    return !(inner && typeof inner === "object" && Object.keys(inner).length === 0);
  } catch {
    return true;
  }
}

function writeAtomic(path: string, text: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, "utf-8");
  renameSync(tmp, path);
}

/** Lay out the private profile and the workspace, and (re)write the hook
 *  gate. Fails closed if anything would bring tools in past the gate. */
function prepareProfile(): { paths: Paths; browser: string } {
  const p = paths();
  const acp = join(p.profile, "antigravity-acp");
  const config = join(p.profile, "config");
  for (const dir of [p.root, p.profile, acp, config, p.workspace, join(p.workspace, ".agents"), p.bin]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if (process.platform !== "win32") chmodSync(p.root, 0o700);

  writeAtomic(join(acp, "settings.json"), JSON.stringify({ auth: { type: "oauth-personal" } }, null, 2));
  // agy enables its built-in swarm plugin in every new profile; its tools
  // would be denied by the gate anyway.
  writeAtomic(join(config, "config.json"), JSON.stringify({ plugins: { swarm: { enabled: false } } }, null, 2));
  for (const [file, key] of [
    ["hooks.json", "hooks"],
    ["mcp_config.json", "mcpServers"],
  ] as const) {
    const f = join(config, file);
    if (existsSync(f) && configAddsSomething(readFileSync(f, "utf-8"), key)) {
      throw new Error(`OpenNetOps' Antigravity profile has an unexpected ${f}. Remove it to use Antigravity here.`);
    }
  }

  const gate = join(p.bin, "gate.cjs");
  const browserScript = join(p.bin, "browser.cjs");
  writeAtomic(gate, GATE_SCRIPT);
  writeAtomic(browserScript, BROWSER_SCRIPT);
  const hooksFile = join(p.workspace, ".agents", "hooks.json");
  const hooks = JSON.stringify(hooksConfig(hookCommand(process.execPath, gate)), null, 2);
  writeAtomic(hooksFile, hooks);
  if (readFileSync(hooksFile, "utf-8") !== hooks || !statSync(gate).isFile()) {
    throw new Error("Couldn't install OpenNetOps' Antigravity tool gate.");
  }
  return { paths: p, browser: browserCommand(process.execPath, browserScript) };
}

function agyEnv(profile: string, browser: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!REMOVED_ENV.has(k.toUpperCase())) env[k] = v;
  return {
    ...env,
    GEMINI_HOME: profile,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    BROWSER: browser,
    // For the hook and BROWSER helpers, which run on Electron's binary.
    ELECTRON_RUN_AS_NODE: "1",
  };
}

/** A sign-in URL from the BROWSER helper, if it's Google's OAuth page. */
export function parseAuthUrl(line: string): string | null {
  const i = line.indexOf(AUTH_URL_MARKER);
  if (i < 0) return null;
  try {
    const url = new URL(JSON.parse(line.slice(i + AUTH_URL_MARKER.length)) as string);
    return url.protocol === "https:" && url.hostname === "accounts.google.com" ? url.toString() : null;
  } catch {
    return null;
  }
}

// ---------------- ACP client ----------------

type RpcId = number | string;

interface RpcMessage {
  jsonrpc?: "2.0";
  id?: RpcId;
  method?: string;
  params?: Record<string, any>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** How long agy may take to sign in (a first Google sign-in in the browser). */
const AUTH_TIMEOUT_MS = 5 * 60_000;

/** One `agy acp` process: newline-delimited JSON-RPC 2.0. */
class AcpServer {
  private nextId = 1;
  private pending = new Map<RpcId, { resolve(v: any): void; reject(e: Error): void }>();
  private exited = false;
  readonly ready: Promise<void>;

  constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    private readonly onNotification: (method: string, params: Record<string, any>) => void,
    private readonly onRequest: (server: AcpServer, id: RpcId, method: string, params: Record<string, any>) => void,
    private readonly onExit: (server: AcpServer, error: string | null) => void,
  ) {
    createInterface({ input: proc.stdout }).on("line", (line) => this.onLine(line));
    createInterface({ input: proc.stderr }).on("line", (line) => {
      const url = parseAuthUrl(line);
      if (url) {
        console.log("[antigravity] opening Google sign-in in the browser");
        void shell.openExternal(url);
      } else if (line.trim()) {
        console.warn(`[antigravity] ${line}`);
      }
    });
    proc.on("error", (e) => this.handleExit(e.message));
    proc.on("exit", (code, signal) => this.handleExit(code === 0 || signal === "SIGTERM" ? null : `exit ${code ?? signal}`));
    this.ready = (async () => {
      await this.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "opennetops", title: "OpenNetOps", version: app.getVersion() },
      });
      // Without this the session has no account (and no models). It reuses
      // the user's Antigravity login, or opens Google sign-in once.
      await withTimeout(
        this.request("authenticate", { methodId: "oauth-personal" }),
        AUTH_TIMEOUT_MS,
        "Antigravity sign-in timed out. Sign in with `agy` in a terminal, then try again.",
      );
    })();
  }

  get alive(): boolean {
    return !this.exited;
  }

  private onLine(line: string): void {
    let m: RpcMessage;
    try {
      m = JSON.parse(line) as RpcMessage;
    } catch {
      console.warn("[antigravity] unparseable line from agy:", line.slice(0, 200));
      return;
    }
    if (m.method && m.id !== undefined) this.onRequest(this, m.id, m.method, m.params ?? {});
    else if (m.method) this.onNotification(m.method, m.params ?? {});
    else if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || `agy error ${m.error.code}`));
      else p.resolve(m.result);
    }
  }

  private write(m: RpcMessage): void {
    if (this.exited) throw new Error("Antigravity isn't running.");
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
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

  notify(method: string, params: unknown): void {
    this.write({ method, params: params as Record<string, any> });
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
    const e = new Error(error ? `Antigravity exited: ${error}` : "Antigravity exited.");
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

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms))),
  ]);
}

let server: AcpServer | null = null;
let starting: Promise<AcpServer> | null = null;

/** The shared agy process, started on first use and again after it exits. */
async function getServer(): Promise<AcpServer> {
  if (server?.alive) return server;
  starting ??= (async () => {
    try {
      const cli = await requireAgyCli();
      await bridge.listen();
      const { paths: p, browser } = prepareProfile();
      const proc = spawn(
        cli,
        [
          "acp",
          "--gemini-dir",
          p.profile,
          "--app-data-dir",
          "antigravity-acp",
          "--include-default-customizations=false",
          "--disable-telemetry",
        ],
        { cwd: p.workspace, env: agyEnv(p.profile, browser), stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      const s = new AcpServer(proc, onNotification, onServerRequest, onServerExit);
      try {
        await s.ready;
      } catch (e) {
        s.stop();
        throw e;
      }
      server = s;
      return s;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

function onServerExit(s: AcpServer, error: string | null): void {
  if (server !== s) return;
  server = null;
  for (const session of sessions.values()) session.onServerExit(error);
}

// ---------------- MCP bridge (OpenNetOps' tools, over HTTP) ----------------

/** MCP protocol versions this endpoint answers with. */
const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface McpHost {
  tools(): ToolSpec[];
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult>;
}

/** Handle one MCP JSON-RPC message. Null for notifications (no response). */
export async function handleMcpMessage(host: McpHost, m: RpcMessage): Promise<RpcMessage | null> {
  if (m.id === undefined || m.id === null) return null;
  const reply = (result: unknown): RpcMessage => ({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize": {
      const asked = m.params?.protocolVersion;
      return reply({
        protocolVersion: typeof asked === "string" && MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: MCP_SERVER, title: "OpenNetOps", version: app.getVersion() },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: host.tools().map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: "object", ...t.parameters },
        })),
      });
    case "tools/call": {
      const name = String(m.params?.name ?? "");
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      const result = await host.callTool(name, args);
      return reply({ content: result.content, isError: !!result.isError });
    }
    default:
      return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

/** Streamable HTTP MCP endpoint on 127.0.0.1, one route per chat session,
 *  all behind one random bearer token. Answers in plain JSON (no SSE). */
class McpBridge {
  private http: Server | null = null;
  private listening: Promise<void> | null = null;
  private readonly token = randomBytes(32).toString("hex");
  private readonly routes = new Map<string, McpHost>();
  private port = 0;

  listen(): Promise<void> {
    this.listening ??= new Promise<void>((resolve, reject) => {
      const http = createServer((req, res) => void this.handle(req, res));
      http.on("error", (e) => {
        this.listening = null;
        reject(e);
      });
      http.listen(0, "127.0.0.1", () => {
        this.port = (http.address() as AddressInfo).port;
        this.http = http;
        resolve();
      });
    });
    return this.listening;
  }

  /** ACP's mcpServers entry for `host`. */
  register(host: McpHost): { entry: Record<string, unknown>; unregister(): void } {
    const route = randomBytes(16).toString("hex");
    this.routes.set(route, host);
    return {
      entry: {
        type: "http",
        name: MCP_SERVER,
        url: `http://127.0.0.1:${this.port}/mcp/${route}`,
        headers: [{ name: "Authorization", value: `Bearer ${this.token}` }],
      },
      unregister: () => this.routes.delete(route),
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const m = /^\/mcp\/([0-9a-f]{32})$/.exec(req.url ?? "");
    const host = m ? this.routes.get(m[1]!) : undefined;
    if (!host) return void res.writeHead(404).end();
    if (req.headers.authorization !== `Bearer ${this.token}`) return void res.writeHead(401).end();
    if (req.method !== "POST") return void res.writeHead(405, { Allow: "POST" }).end();
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 16 * 1024 * 1024) return void res.writeHead(413).end();
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return void res.writeHead(400).end();
    }
    const batch = Array.isArray(parsed);
    const msgs = (batch ? parsed : [parsed]) as RpcMessage[];
    const replies = (
      await Promise.all(
        msgs.map((msg) =>
          handleMcpMessage(host, msg).catch(
            (e): RpcMessage => ({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e?.message ?? e) } }),
          ),
        ),
      )
    ).filter((r): r is RpcMessage => r !== null);
    if (replies.length === 0) return void res.writeHead(202).end();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(batch ? replies : replies[0]));
  }

  stop(): void {
    this.http?.close();
    this.http = null;
    this.listening = null;
    this.routes.clear();
  }
}

const bridge = new McpBridge();

// ---------------- chat → session mapping ----------------

function sessionsFilePath(): string {
  return join(app.getPath("userData"), "antigravity-sessions.json");
}

function readSessionMap(): Record<string, string> {
  try {
    const p = sessionsFilePath();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, "utf-8")) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
    ) as Record<string, string>;
  } catch (e) {
    console.warn("[antigravity] failed to read antigravity-sessions.json:", e);
    return {};
  }
}

function writeSessionId(key: string, sessionId: string | null): void {
  const map = readSessionMap();
  if (sessionId) map[key] = sessionId;
  else delete map[key];
  writeAtomic(sessionsFilePath(), JSON.stringify(map, null, 2));
}

// ---------------- model catalog ----------------

interface NewSessionResult {
  sessionId: string;
  models?: { availableModels?: Array<{ modelId: string; name: string }>; currentModelId?: string };
  configOptions?: Array<{
    id: string;
    currentValue?: string;
    options?: Array<{ value: string; name: string }>;
  }>;
}

/** agy's models, grouped the way its `model` config option groups them:
 *  one family ("gemini-3.8-flash") with the reasoning levels its
 *  "<family>-<level>" model ids show. */
export interface AgyFamily {
  id: string;
  name: string;
  levels: string[];
}

export interface AgyCatalog {
  families: AgyFamily[];
  /** agy's own default family and level for a new session. */
  defaultFamily: string | null;
  defaultLevel: string | null;
}

export function catalogFromSession(r: NewSessionResult): AgyCatalog {
  const modelOpt = r.configOptions?.find((o) => o.id === "model");
  const levelOpt = r.configOptions?.find((o) => o.id === "thought_level");
  const ids = (r.models?.availableModels ?? []).map((m) => m.modelId);
  const families = (modelOpt?.options ?? []).map((o) => ({
    id: o.value,
    name: o.name,
    levels: AGY_LEVELS.filter((l) => ids.includes(`${o.value}-${l}`)),
  }));
  return {
    families,
    defaultFamily: modelOpt?.currentValue ?? families[0]?.id ?? null,
    defaultLevel: levelOpt?.currentValue ?? null,
  };
}

export function toCatalogModel(f: AgyFamily, defaultLevel: string | null): CatalogModel {
  const reasoning = f.levels.length > 0;
  return {
    id: f.id,
    name: f.name,
    created: 0,
    // agy reports the window per session (usage_update).
    contextLength: null,
    maxOutput: null,
    reasoning,
    reasoningEfforts: reasoning ? [...f.levels] : null,
    reasoningDefault: reasoning ? (defaultLevel && f.levels.includes(defaultLevel) ? defaultLevel : f.levels.at(-1)!) : null,
    // agy has no "off" level.
    reasoningMandatory: reasoning,
    reasoningDefaultEnabled: reasoning,
    // ACP advertises image input for the agent as a whole; GPT-OSS is
    // text-only.
    vision: !f.id.startsWith("gpt-oss"),
    // No per-token prices: usage is covered by the Google plan.
    inputPrice: null,
    outputPrice: null,
    cacheReadPrice: null,
    cacheWritePrice: null,
  };
}

/** Our thinking level → agy's thought_level for a family, or null when the
 *  family has no levels. Levels the family lacks fall back to the closest. */
export function levelFor(level: ThinkingLevel, levels: string[]): string | null {
  if (levels.length === 0) return null;
  const want = level === "max" ? "xhigh" : level === "off" || level === "minimal" ? "low" : level;
  if (levels.includes(want)) return want;
  const order: string[] = [...AGY_LEVELS];
  const target = order.indexOf(want);
  return [...levels].sort((a, b) => Math.abs(order.indexOf(a) - target) - Math.abs(order.indexOf(b) - target))[0]!;
}

let catalogCache: { fetchedAt: number; catalog: AgyCatalog } | null = null;

function noteCatalog(r: NewSessionResult): void {
  const catalog = catalogFromSession(r);
  if (catalog.families.length > 0) catalogCache = { fetchedAt: Date.now(), catalog };
}

async function loadCatalog(force: boolean): Promise<AgyCatalog> {
  if (!force && catalogCache) return catalogCache.catalog;
  const s = await getServer();
  const r = await s.request<NewSessionResult>("session/new", { cwd: paths().workspace, mcpServers: [] });
  void s.request("session/close", { sessionId: r.sessionId }).catch(() => {});
  noteCatalog(r);
  if (!catalogCache) throw new Error("Antigravity didn't list any models for this account.");
  return catalogCache.catalog;
}

/** Models the user's Antigravity login can use. */
export async function antigravityCatalog(force: boolean): Promise<{ fetchedAt: number; models: CatalogModel[] }> {
  const status = await agyCliStatus();
  if (status.state !== "ok") return { fetchedAt: 0, models: [] };
  try {
    const c = await loadCatalog(force);
    return {
      fetchedAt: catalogCache?.fetchedAt ?? Date.now(),
      models: c.families.map((f) => toCatalogModel(f, c.defaultLevel)),
    };
  } catch (e) {
    console.warn("[antigravity] model list failed:", e);
    return catalogCache
      ? {
          fetchedAt: catalogCache.fetchedAt,
          models: catalogCache.catalog.families.map((f) => toCatalogModel(f, catalogCache!.catalog.defaultLevel)),
        }
      : { fetchedAt: 0, models: [] };
  }
}

/** The family and level to send for a config: always explicit. */
async function resolveConfig(config: SessionConfig): Promise<{ model: string; level: string | null }> {
  const c = await loadCatalog(false);
  const model = config.model === AGY_DEFAULT_MODEL_ID ? c.defaultFamily : config.model;
  if (!model) throw new Error("Antigravity didn't list any models for this account.");
  const family = c.families.find((f) => f.id === model);
  if (!family) throw new Error(`Antigravity doesn't offer the model "${model}" to this account.`);
  return { model, level: levelFor(config.thinkingLevel, family.levels) };
}

async function applyConfig(s: AcpServer, sessionId: string, config: SessionConfig): Promise<void> {
  const { model, level } = await resolveConfig(config);
  await s.request("session/set_config_option", { sessionId, configId: "model", value: model });
  if (level) await s.request("session/set_config_option", { sessionId, configId: "thought_level", value: level });
}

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
export function cleanArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) return {};
  const { toolSummary: _summary, ...rest } = args as Record<string, unknown>;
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
  private route: { entry: Record<string, unknown>; unregister(): void } | null = null;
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

  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (this.closed) return Promise.resolve({ content: [{ type: "text", text: "The session was closed." }], isError: true });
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
    if (this.closed) throw new Error("The Antigravity session was closed.");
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
        if (this.everLoaded) this.emit("antigravity:sessionReset");
      }
    }
    const r = await s.request<NewSessionResult>("session/new", common);
    noteCatalog(r);
    this.sessionId = r.sessionId;
    registerSession(r.sessionId, this);
    writeSessionId(this.req.key, r.sessionId);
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

  onUpdate(update: Record<string, any>): void {
    this.emit("antigravity:event", "update", update);
  }

  /** Allow our own MCP tools (the renderer runs its approvals inside them);
   *  refuse anything else. The hook gate already denies built-ins. */
  onPermission(server: AcpServer, id: RpcId, params: Record<string, any>): void {
    const name = String(params.toolCall?.name ?? "");
    const options = (params.options ?? []) as Array<{ optionId: string; kind: string }>;
    const ours = name.startsWith(TOOL_PREFIX) && !this.closed;
    if (ours) {
      const queue = this.permitted.get(name) ?? [];
      queue.push(String(params.toolCall?.toolCallId ?? ""));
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
    this.failPendingTools("The session was closed.");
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

function registerSession(sessionId: string, s: AgySession): void {
  bySessionId.set(sessionId, s);
}

function unregisterSession(sessionId: string, s: AgySession): void {
  if (bySessionId.get(sessionId) === s) bySessionId.delete(sessionId);
}

/** Text collectors for one-shot completions, by agy session id. */
const completions = new Map<string, (update: Record<string, any>) => void>();

function onNotification(method: string, params: Record<string, any>): void {
  if (method !== "session/update") return;
  const sessionId = typeof params.sessionId === "string" ? params.sessionId : null;
  if (!sessionId || !params.update) return;
  completions.get(sessionId)?.(params.update);
  bySessionId.get(sessionId)?.onUpdate(params.update);
}

function onServerRequest(s: AcpServer, id: RpcId, method: string, params: Record<string, any>): void {
  if (method === "session/request_permission") {
    const session = bySessionId.get(String(params.sessionId ?? ""));
    if (session) return session.onPermission(s, id, params);
    // A completion's session, or one no chat holds: nothing may run.
    const reject = (params.options ?? []).find((o: { kind: string }) => o.kind === "reject_once");
    s.respond(id, reject ? { outcome: { outcome: "selected", optionId: reject.optionId } } : { outcome: { outcome: "cancelled" } });
    return;
  }
  // OpenNetOps advertises no fs or terminal capability.
  s.respondError(id, `OpenNetOps doesn't handle ${method}`);
}

// ---------------- one-shot completions (titles, summaries) ----------------

export interface CompleteRequest {
  system: string;
  user: string;
}

/** Cheapest family for titles: a Flash model when there is one. */
function completionFamily(c: AgyCatalog): AgyFamily | null {
  return c.families.find((f) => /flash/i.test(f.id)) ?? c.families.find((f) => f.id === c.defaultFamily) ?? c.families[0] ?? null;
}

async function complete(
  req: CompleteRequest,
): Promise<{ text: string; usage: { input: number; output: number; cost: number } } | null> {
  const status = await agyCliStatus();
  if (status.state !== "ok") return null;
  let sessionId: string | null = null;
  try {
    const s = await getServer();
    const catalog = await loadCatalog(false);
    const family = completionFamily(catalog);
    if (!family) return null;
    const r = await s.request<NewSessionResult>("session/new", {
      cwd: paths().workspace,
      mcpServers: [],
      _meta: { antigravity: { systemPrompt: { append: req.system } } },
    });
    const id = r.sessionId;
    sessionId = id;
    let text = "";
    completions.set(id, (u) => {
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") text += String(u.content.text ?? "");
    });
    await s.request("session/set_config_option", { sessionId: id, configId: "model", value: family.id });
    const level = levelFor("low", family.levels);
    if (level) await s.request("session/set_config_option", { sessionId: id, configId: "thought_level", value: level });
    // The task goes in the message as well: models tend to answer the text
    // as a chat message rather than follow appended instructions alone.
    const prompt = `${req.system}\n\n<input>\n${req.user}\n</input>`;
    const result = await withTimeout(
      s.request<{ stopReason?: string; usage?: { inputTokens?: number; outputTokens?: number } }>("session/prompt", {
        sessionId: id,
        prompt: [{ type: "text", text: prompt }],
      }),
      60_000,
      "timed out",
    );
    if (result?.stopReason !== "end_turn" || !text.trim()) return null;
    return {
      text: text.trim(),
      usage: { input: result.usage?.inputTokens ?? 0, output: result.usage?.outputTokens ?? 0, cost: 0 },
    };
  } catch (e) {
    console.warn("[antigravity] complete failed:", e);
    if (sessionId) server?.notify("session/cancel", { sessionId });
    return null;
  } finally {
    if (sessionId) {
      completions.delete(sessionId);
      void server?.request("session/close", { sessionId }).catch(() => {});
    }
  }
}

// ---------------- IPC ----------------

export function registerAntigravityIpc(): void {
  /** Set up the chat's session and load it, so the renderer knows whether
   *  agy still has the conversation before the first message. */
  ipcMain.handle("antigravity:start", async (e, req: StartRequest): Promise<{ resumed: boolean }> => {
    sessions.get(req.key)?.close();
    const sessionId = readSessionMap()[req.key] ?? null;
    const session = new AgySession(req, e.sender, sessionId);
    sessions.set(req.key, session);
    const { resumed } = await session.ensureSession();
    return { resumed };
  });

  ipcMain.handle("antigravity:send", async (_e, key: string, content: UserContent) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Antigravity session ${key}`);
    await s.send(content);
  });

  ipcMain.handle("antigravity:compact", async (_e, key: string) => {
    const s = sessions.get(key);
    if (!s) throw new Error(`no Antigravity session ${key}`);
    await s.compact();
  });

  ipcMain.handle("antigravity:cliStatus", (_e, force: unknown) => agyCliStatus(force === true));

  /** Forget a picked executable and go back to auto-detection. A specific
   *  path can only come from main's own file dialog. */
  ipcMain.handle("antigravity:useAutoDetect", async (): Promise<AgyCliStatus> => {
    writeConfiguredPath(null);
    restartServer();
    return agyCliStatus(true);
  });

  ipcMain.handle("antigravity:pickCliPath", async (e): Promise<AgyCliStatus | null> => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const opts: OpenDialogOptions = {
      title: "Locate the Antigravity CLI (agy)",
      properties: ["openFile"],
      filters:
        process.platform === "win32" ? [{ name: "agy", extensions: ["exe"] }] : [{ name: "All files", extensions: ["*"] }],
    };
    const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (result.canceled || !result.filePaths[0]) return null;
    writeConfiguredPath(result.filePaths[0]);
    restartServer();
    return agyCliStatus(true);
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

  ipcMain.handle("antigravity:complete", (_e, req: CompleteRequest) => complete(req));
}

/** Drop the running agy process (a different executable was picked). */
function restartServer(): void {
  catalogCache = null;
  server?.stop();
}

export function stopAllAntigravitySessions(): void {
  for (const s of sessions.values()) s.close();
  sessions.clear();
  server?.stop();
  server = null;
  bridge.stop();
}
