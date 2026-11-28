// The `codex app-server` process (JSON-RPC over stdio) that every Codex
// chat shares, started on first use with codexIsolation.ts' flags.

import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { Params } from "../src/lib/wire";
import { requireCodexCli } from "./codexCli";
import { isolationArgs, workspaceDir } from "./codexIsolation";

export type RpcId = number | string;

interface RpcMessage {
  id?: RpcId;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One `codex app-server` process. Newline-delimited JSON-RPC 2.0 without the
 *  "jsonrpc" field, as app-server speaks it. */
export class AppServer {
  private nextId = 1;
  private pending = new Map<RpcId, { resolve(v: unknown): void; reject(e: Error): void }>();
  private exited = false;
  readonly ready: Promise<void>;

  constructor(
    private readonly proc: ChildProcessWithoutNullStreams,
    readonly cli: string,
    private readonly onNotification: (method: string, params: Params) => void,
    private readonly onRequest: (server: AppServer, id: RpcId, method: string, params: Params) => void,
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

  notify(method: string, params?: unknown): void {
    this.write({ method, ...(params === undefined ? {} : { params: params as Params }) });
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

/** Where the shared app-server's traffic goes; codexHarness.ts sets them. */
export interface ServerHandlers {
  notification(method: string, params: Params): void;
  request(server: AppServer, id: RpcId, method: string, params: Params): void;
  /** The shared server exited (it restarts on next use). */
  exit(error: string | null): void;
}

let handlers: ServerHandlers = { notification: () => {}, request: () => {}, exit: () => {} };

export function setServerHandlers(h: ServerHandlers): void {
  handlers = h;
}

/** The running app-server, if any (doesn't start one). */
export function currentServer(): AppServer | null {
  return server;
}

/** The shared app-server, started on first use and again after it exits. */
export async function getServer(): Promise<AppServer> {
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
      const s = new AppServer(
        proc,
        cli,
        (method, params) => handlers.notification(method, params),
        (srv, id, method, params) => handlers.request(srv, id, method, params),
        (srv, error) => {
          if (server !== srv) return;
          server = null;
          handlers.exit(error);
        },
      );
      await s.ready;
      server = s;
      return s;
    } finally {
      starting = null;
    }
  })();
  return starting;
}

/** Stop the shared app-server (it starts again on next use). */
export function stopServer(): void {
  server?.stop();
  server = null;
}
