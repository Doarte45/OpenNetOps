import type { SidecarInfo } from "../types/api";
import type { SimPath } from "./simPath";

export type Mode = "show" | "config";

export interface Batch {
  device: string;
  mode: Mode;
  commands: string[];
  /** Raise the output line cap for this batch (output that gets parsed). */
  max_lines?: number;
}

export interface CommandResult {
  command: string;
  output: string;
  truncated: boolean;
  duration_ms: number;
  /** A simulated ping/traceroute's path, for the canvas. */
  sim_path?: SimPath | null;
}

export interface BatchResult {
  device: string;
  mode: Mode;
  ok: boolean;
  error: string | null;
  results: CommandResult[];
  /** A Simulated device's new stored configuration, after a commit changed it. */
  sim_config?: string[] | null;
}

/** A Simulated device's Terminal session state, opaque to the app. */
export type SimLineState = Record<string, unknown>;

export interface SimLineResult {
  output: string;
  /** Printed after the output; may span lines (VyOS's "[edit]"). */
  prompt: string;
  state: SimLineState;
  /** The Device's new stored configuration, when the line committed one. */
  config: string[] | null;
  /** The line ended the session (`exit` at the top level). */
  closed: boolean;
  /** The `?` key asks for help as you type (VyOS), rather than typing `?`. */
  help_key: boolean;
}

export type WarningSeverity = "error" | "warning" | "info";

/** One issue produced by the backend while ingesting a topology document.
 *  `error` = device not indexed; `warning` = indexed but unusable;
 *  `info` = informational (e.g. a diagram-only OS). */
export interface TopologyWarning {
  severity: WarningSeverity;
  code: string;
  message: string;
  node_id?: string | null;
  node_name?: string | null;
  field?: string | null;
}

export interface SetTopologyResponse {
  devices_indexed: number;
  warnings: TopologyWarning[];
}

export interface CredentialMeta {
  ref: string;
  username: string;
  has_enable_password: boolean;
}

export interface CredentialListResponse {
  refs: CredentialMeta[];
}

export interface CredentialUpdatePatch {
  username?: string;
  password?: string;
  enable_password?: string;
  clear_enable_password?: boolean;
}

export interface Gns3NodeStatus {
  node_id: string;
  name: string;
  /** "started" | "stopped" | "suspended", or "always_on" for built-ins GNS3
   *  can't stop (clouds, NAT, switches, hubs); null for closed projects. */
  status: string | null;
}

export type Gns3NodeAction = "start" | "stop" | "reload";

/** Every node's status after an action, and the nodes it failed on. */
export interface Gns3NodeActionResult {
  nodes: Gns3NodeStatus[];
  failures: { node_id: string; error: string }[];
}

/** A GNS3 template, with the OS and canvas kind a node made from it gets. */
export interface Gns3Template {
  template_id: string;
  name: string;
  category: string | null;
  template_type: string | null;
  builtin: boolean;
  kind: string;
  vendor: string | null;
  vendor_reason: string;
}

export interface Gns3LinkEnd {
  node_id: string;
  adapter_number: number;
  port_number: number;
}

/** Thrown by SidecarClient for non-2xx responses; `detail` is FastAPI's
 *  error message when there is one. */
export class SidecarError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string,
  ) {
    super(message);
  }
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

  /** The WebSocket behind a live Terminal session (see terminal_ws.py). It
   *  takes the token in its first message, not in the URL. */
  get terminalSocketUrl(): string {
    return `${this.base.replace(/^http/, "ws")}/terminal/ws`;
  }

  /** The sidecar bearer token, used by pi-ai as its apiKey so the proxy's
   *  auth check passes without exposing the provider key. */
  get authToken(): string {
    return this.token;
  }

  private async req<T>(
    path: string,
    body?: unknown,
    method?: "GET" | "POST" | "PUT" | "DELETE",
  ): Promise<T> {
    const resolvedMethod = method ?? (body === undefined ? "GET" : "POST");
    const res = await fetch(`${this.base}${path}`, {
      method: resolvedMethod,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      let detail = text;
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.detail === "string") detail = parsed.detail;
      } catch {
        /* not JSON */
      }
      throw new SidecarError(`${path} -> ${res.status}: ${text}`, res.status, detail);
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

  async listCreds(): Promise<CredentialListResponse> {
    return this.req("/creds");
  }

  async createCred(
    ref: string,
    username: string,
    password: string,
    enablePassword?: string,
  ): Promise<CredentialListResponse> {
    return this.req("/creds", {
      ref,
      username,
      password,
      enable_password: enablePassword || undefined,
    });
  }

  async updateCred(
    ref: string,
    patch: CredentialUpdatePatch,
  ): Promise<CredentialListResponse> {
    return this.req(`/creds/${encodeURIComponent(ref)}`, patch, "PUT");
  }

  async deleteCred(ref: string): Promise<CredentialListResponse> {
    return this.req(`/creds/${encodeURIComponent(ref)}`, undefined, "DELETE");
  }

  async setTopology(document: unknown): Promise<SetTopologyResponse> {
    return this.req("/topology", { document });
  }

  /** One line typed in a Terminal session on a Simulated device. `state` is
   *  what the previous line returned ({} to open the session). */
  /** With `help`, the line is unfinished: answer what may follow it (the
   *  `?` key) and leave the session as it was. */
  async simLine(device: string, line: string, state: SimLineState, help = false): Promise<SimLineResult> {
    return this.req("/terminal/sim/line", { device, line, state, ...(help ? { help } : {}) });
  }

  async testConnection(device: string): Promise<{ ok: boolean; error: string | null }> {
    return this.req("/test_connection", { device });
  }

  async execute(batches: Batch[]): Promise<{ batches: BatchResult[] }> {
    return this.req("/execute", { batches });
  }

  /** Run all batches concurrently over a single HTTP NDJSON stream so large
   *  multi-device checks never hit Chromium's 6-connection/origin cap while
   *  still delivering per-batch progress as each device finishes. */
  async executeStream(
    batches: Batch[],
    onBatch: (result: BatchResult, index: number) => void,
  ): Promise<void> {
    const res = await fetch(`${this.base}/execute/stream`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ batches }),
    });
    if (!res.ok) {
      const text = await res.text();
      let detail = text;
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.detail === "string") detail = parsed.detail;
      } catch {
        /* not JSON */
      }
      throw new SidecarError(`/execute/stream -> ${res.status}: ${text}`, res.status, detail);
    }
    const reader = res.body?.getReader();
    const handleLine = (line: string) => {
      const msg = JSON.parse(line) as { index?: number; batch?: BatchResult; done?: boolean };
      if (msg.done) return true;
      if (typeof msg.index === "number" && msg.batch) onBatch(msg.batch, msg.index);
      return false;
    };
    if (!reader) {
      const text = await res.text();
      for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed) handleLine(trimmed);
      }
      return;
    }
    const decoder = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (value) buf += decoder.decode(value, { stream: !done });
        let nl: number;
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) handleLine(line);
        }
        if (done) break;
      }
      const rest = buf.trim();
      if (rest) handleLine(rest);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  /** Open a GNS3 project on the connected server and return it as an
   *  `.onops` document. `vendorOverrides` maps GNS3 template ids to
   *  vendors the user picked before. */
  async gns3Import(
    projectId: string,
    vendorOverrides: Record<string, string> = {},
  ): Promise<unknown> {
    return this.req("/gns3/import", {
      project_id: projectId,
      vendor_overrides: vendorOverrides,
    });
  }

  async gns3Status(projectId: string): Promise<Gns3NodeStatus[]> {
    return this.req(`/gns3/projects/${encodeURIComponent(projectId)}/status`);
  }

  /** Start/stop/reload nodes; omit `nodeIds` for every node in the project. */
  async gns3NodeAction(
    projectId: string,
    action: Gns3NodeAction,
    nodeIds?: string[],
  ): Promise<Gns3NodeActionResult> {
    return this.req("/gns3/nodes/action", {
      project_id: projectId,
      action,
      node_ids: nodeIds ?? null,
    });
  }

  async gns3Projects(): Promise<{ project_id: string; name: string; status: string }[]> {
    return this.req("/gns3/projects");
  }

  /** Close a project on the GNS3 server; GNS3 stops its running nodes. */
  async gns3CloseProject(projectId: string): Promise<void> {
    await this.req(`/gns3/projects/${encodeURIComponent(projectId)}/close`, {});
  }

  async gns3Templates(): Promise<Gns3Template[]> {
    return this.req("/gns3/templates");
  }

  /** Create a node from a template at GNS3 scene coordinates. Returns it as
   *  an `.onops` node (raw document shape), plus a warning when GNS3 kept
   *  its own name. */
  async gns3CreateNode(body: {
    project_id: string;
    template_id: string;
    x: number;
    y: number;
    name?: string;
    vendor_overrides?: Record<string, string>;
  }): Promise<{ node: any; warning: string | null }> {
    return this.req("/gns3/nodes/create", body);
  }

  /** Rename and/or move a node. Returns the name GNS3 ended up with (it
   *  silently de-duplicates names). */
  async gns3UpdateNode(body: {
    project_id: string;
    node_id: string;
    name?: string;
    x?: number;
    y?: number;
  }): Promise<{ name: string | null }> {
    return this.req("/gns3/nodes/update", body);
  }

  async gns3DeleteNode(projectId: string, nodeId: string): Promise<void> {
    await this.req("/gns3/nodes/delete", { project_id: projectId, node_id: nodeId });
  }

  async gns3CreateLink(projectId: string, a: Gns3LinkEnd, b: Gns3LinkEnd): Promise<{ link_id: string }> {
    return this.req("/gns3/links/create", { project_id: projectId, a, b });
  }

  async gns3DeleteLink(projectId: string, linkId: string): Promise<void> {
    await this.req("/gns3/links/delete", { project_id: projectId, link_id: linkId });
  }
}
