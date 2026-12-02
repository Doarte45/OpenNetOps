// Shapes shared by the Antigravity harness modules: what the renderer sends,
// the tool-name prefix agy gives our MCP tools, and the JSON-RPC message.

import type { Params } from "../src/lib/wire";
import type { ThinkingLevel } from "../src/types/api";

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Params;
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

export type RpcId = number | string;

export interface RpcMessage {
  jsonrpc?: "2.0";
  id?: RpcId;
  method?: string;
  params?: Params;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}
