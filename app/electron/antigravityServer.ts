// The `agy acp` process (ACP: JSON-RPC 2.0 over stdio) that every
// Antigravity chat shares, started on first use in the private profile.

import { app, shell } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Params } from "../src/lib/wire";
import { requireAgyCli } from "./antigravityCli";
import { bridge } from "./antigravityMcp";
import { agyEnv, parseAuthUrl, prepareProfile } from "./antigravityProfile";
import type { RpcId, RpcMessage } from "./antigravityTypes";

/** How long agy may take to sign in (a first Google sign-in in the browser). */
const AUTH_TIMEOUT_MS = 5 * 60_000;

/** One `agy acp` process: newline-delimited JSON-RPC 2.0. */
export class AcpServer {
  private nextId = 1;
  private pending = new Map<RpcId, { resolve(v: unknown): void; reject(e: Error): void }>();
  private exited = false;
  readonly ready: Promise<void>;

  constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    private readonly onNotification: (method: string, params: Params) => void,
    private readonly onRequest: (server: AcpServer, id: RpcId, method: string, params: Params) => void,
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

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.write({ id, method, params: params as Params });
      } catch (e) {
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ method, params: params as Params });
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

export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(message)), ms))),
  ]);
}

let server: AcpServer | null = null;
let starting: Promise<AcpServer> | null = null;

/** Where the shared agy process's traffic goes; antigravityHarness.ts sets
 *  them. */
export interface ServerHandlers {
  notification(method: string, params: Params): void;
  request(server: AcpServer, id: RpcId, method: string, params: Params): void;
  /** The shared process exited (it restarts on next use). */
  exit(error: string | null): void;
}

let handlers: ServerHandlers = { notification: () => {}, request: () => {}, exit: () => {} };

export function setServerHandlers(h: ServerHandlers): void {
  handlers = h;
}

/** The running agy process, if any (doesn't start one). */
export function currentServer(): AcpServer | null {
  return server;
}

/** Stop the shared agy process (it starts again on next use). */
export function stopServer(): void {
  server?.stop();
  server = null;
}

/** The shared agy process, started on first use and again after it exits. */
export async function getServer(): Promise<AcpServer> {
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
      const s = new AcpServer(
        proc,
        (method, params) => handlers.notification(method, params),
        (srv, id, method, params) => handlers.request(srv, id, method, params),
        (srv, error) => {
          if (server !== srv) return;
          server = null;
          handlers.exit(error);
        },
      );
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
