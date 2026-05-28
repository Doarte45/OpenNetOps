import type { SidecarInfo } from "../types/api";

export type Mode = "show" | "config";

export interface Batch {
  device: string;
  mode: Mode;
  commands: string[];
}

export interface CommandResult {
  command: string;
  output: string;
  truncated: boolean;
  duration_ms: number;
}

export interface BatchResult {
  device: string;
  mode: Mode;
  ok: boolean;
  error: string | null;
  results: CommandResult[];
}

export class SidecarClient {
  private base: string;
  private token: string;

  constructor(info: SidecarInfo) {
    this.base = `http://127.0.0.1:${info.port}`;
    this.token = info.token;
  }

  /** Base URL for the OpenAI-compatible LLM proxy (pi-ai appends
   *  `/chat/completions`). The renderer talks to the LLM through here so the
   *  real provider key stays in the sidecar. */
  get chatBaseUrl(): string {
    return `${this.base}/v1`;
  }

  /** The sidecar bearer token, used by pi-ai as its apiKey so the proxy's
   *  auth check passes without exposing the provider key. */
  get authToken(): string {
    return this.token;
  }

  private async req<T>(path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${path} -> ${res.status}: ${text}`);
    }
    return (await res.json()) as T;
  }

  async healthz(): Promise<{ status: string }> {
    const res = await fetch(`${this.base}/healthz`);
    return (await res.json()) as { status: string };
  }

  async vendors(): Promise<{ vendors: string[] }> {
    return this.req("/vendors");
  }

  async unlockCreds(
    path: string,
    password: string,
    createIfMissing: boolean,
  ): Promise<{ refs: string[] }> {
    return this.req("/creds/unlock", {
      path,
      password,
      create_if_missing: createIfMissing,
    });
  }

  async setTopology(document: unknown): Promise<{ devices_indexed: number }> {
    return this.req("/topology", { document });
  }

  async testConnection(device: string): Promise<{ ok: boolean; error: string | null }> {
    return this.req("/test_connection", { device });
  }

  async execute(batches: Batch[]): Promise<{ batches: BatchResult[] }> {
    return this.req("/execute", { batches });
  }
}
