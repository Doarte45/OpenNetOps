// OpenNetOps' tools as an MCP server for agy: a Streamable HTTP endpoint on
// 127.0.0.1, one route per chat session, that forwards tool calls to it.

import { app } from "electron";
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Params } from "../src/lib/wire";
import type { CliToolResult, CliToolSpec } from "../src/types/api";
import { MCP_SERVER, type RpcMessage } from "./antigravityTypes";

/** MCP protocol versions this endpoint answers with. */
const MCP_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export interface McpHost {
  tools(): CliToolSpec[];
  callTool(name: string, args: Params): Promise<CliToolResult>;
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
      const args = (m.params?.arguments ?? {}) as Params;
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
  register(host: McpHost): { entry: Params; unregister(): void } {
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

export const bridge = new McpBridge();
