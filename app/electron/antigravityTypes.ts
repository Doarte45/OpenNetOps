// Shapes shared by the Antigravity harness modules: the tool-name prefix agy
// gives our MCP tools, and the JSON-RPC message. What the renderer sends is
// in src/types/api.d.ts (the Cli* shapes).

import type { Params } from "../src/lib/wire";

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
