import type { ThemePreference } from "./theme";

export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  path: string;
  contents: string;
}

import type { ModelOptionRecord, ThinkingLevel } from "../lib/modelRecord";

export type { ModelOptionRecord, ThinkingLevel };

export interface ModelSettings {
  /** Stored as a full record (not just an id) so a model picked from the
   *  catalog without starring it still resolves offline. */
  selectedModel: ModelOptionRecord;
  /** Starred models, pinned to the top of the picker in this order. */
  favoriteModels: ModelOptionRecord[];
  /** The user's preferred reasoning effort. The renderer clamps it to the
   *  levels the selected model supports, so it survives model switches. */
  thinkingLevel: ThinkingLevel;
}

/** One entry of the OpenRouter catalog, slimmed down by
 *  electron/modelCatalog.ts. Prices are USD per million tokens (OpenRouter
 *  reports per-token strings); null when OpenRouter has no fixed value, e.g.
 *  routers like openrouter/auto report -1 for "varies". */
export interface CatalogModel {
  id: string;
  /** Vendor-prefixed display name, e.g. "Anthropic: Claude Sonnet 5.5". */
  name: string;
  /** Unix seconds when the model was listed on OpenRouter. */
  created: number;
  contextLength: number | null;
  maxOutput: number | null;
  reasoning: boolean;
  /** OpenRouter's `reasoning.supported_efforts` as listed (may include
   *  "none"); null when not listed. */
  reasoningEfforts: string[] | null;
  /** Effort used when none is sent; "none" = off by default. */
  reasoningDefault: string | null;
  /** Reasoning can't be turned off. */
  reasoningMandatory: boolean;
  /** Whether the model reasons when no reasoning parameter is sent. */
  reasoningDefaultEnabled: boolean | null;
  /** Accepts image input. */
  vision: boolean;
  inputPrice: number | null;
  outputPrice: number | null;
  /** Prompt-cache read/write prices; null without prompt caching. */
  cacheReadPrice: number | null;
  cacheWritePrice: number | null;
  /** An older, pinned version kept for compatibility (Claude Code lists
   *  these alongside the aliases for the newest of each family). The picker
   *  tucks them under "Legacy models". */
  legacy?: boolean;
}

export interface CatalogSnapshot {
  /** Epoch ms of the last successful fetch; 0 if none ever succeeded. */
  fetchedAt: number;
  models: CatalogModel[];
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  topologyPath: string | null;
  createdAt: number;
  updatedAt: number;
  messages: unknown[];
  /** True once we've made (or attempted) the one-shot LLM title call.
   *  Missing/false means the session is eligible for backfill. */
  titleGenerated?: boolean;
  /** Token and spend totals of messages that compaction replaced with a
   *  summary, so the chat's running total survives it. */
  carriedUsage?: { input: number; output: number; cost: number };
  /** Thread lifecycle. Missing means "open" (chats saved before threads
   *  existed). Settled threads drop to the inbox's Settled section. */
  status?: "open" | "settled";
  /** Epoch ms the thread was last settled. */
  settledAt?: number;
  /** Agent harness the thread runs on, fixed once it has messages. Missing
   *  means "pi" (threads saved before harnesses existed). */
  harness?: AgentHarness;
}

/** One per-command result inside an operation batch. Mirrors the sidecar's
 *  CommandResult so persisted operations are self-contained. */
export interface OperationCommandResult {
  command: string;
  output: string;
  truncated: boolean;
  duration_ms: number;
}

/** One device batch inside an operation. Mirrors the sidecar's BatchResult. */
export interface OperationBatchResult {
  device: string;
  mode: "show" | "config";
  ok: boolean;
  error: string | null;
  results: OperationCommandResult[];
}

/** A durable audit record for a single run_commands / quick-action execution.
 *  Keyed by topology file path like ChatSessionRecord. */
export type OperationSource = "agent" | "quick_action" | "state_check" | "terminal";

export interface OperationRecord {
  id: string;
  topologyPath: string | null;
  startedAt: number;
  durationMs: number;
  source: OperationSource;
  request: string;
  approval: "approved" | "rejected" | "not_required";
  devices: string[];
  status: "ok" | "partial" | "failed" | "rejected";
  /** Full per-device results; null when rejected or when execute threw. */
  batches: OperationBatchResult[] | null;
  /** Top-level error if sidecar.execute threw before producing batches. */
  error?: string;
}

/** Claude Code via the Claude Agent SDK, Codex via `codex app-server`,
 *  Antigravity via `agy acp`, or pi-agent-core over OpenRouter. */
export type AgentHarness = "claude" | "codex" | "antigravity" | "pi";

/** Renderer-side shapes for electron/claudeHarness.ts. */
export interface ClaudeToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ClaudeSessionConfig {
  model: string;
  thinkingLevel: ThinkingLevel;
}

export interface ClaudeStartRequest extends ClaudeSessionConfig {
  key: string;
  systemPrompt: string;
  tools: ClaudeToolSpec[];
}

export type ClaudeUserContent = Array<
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

export interface ClaudeToolCall {
  callId: string;
  name: string;
  args: unknown;
}

export interface ClaudeToolResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** The user's Claude Code install, as found by electron/claudeCli.ts. */
export type ClaudeCliStatus =
  | {
      state: "ok";
      path: string;
      version: string;
      source: "configured" | "path" | "default";
      /** Older than the version the bundled Agent SDK was built against. */
      outdated: boolean;
    }
  | { state: "missing"; searched: string[] }
  | { state: "invalid"; path: string; source: "configured" | "path" | "default"; error: string };

export interface ClaudeCompletion {
  text: string;
  usage: { input: number; output: number; cost: number };
}

/** Renderer-side shapes for electron/codexHarness.ts. */
export interface CodexStartRequest extends ClaudeSessionConfig {
  key: string;
  systemPrompt: string;
  tools: ClaudeToolSpec[];
}

/** One user message in app-server's UserInput shape. */
export type CodexUserInput = Array<
  { type: "text"; text: string; text_elements: [] } | { type: "image"; url: string }
>;

export interface CodexToolCall {
  /** Opaque id main uses to route the result back. */
  callId: string;
  /** Codex's own id for the call; also on the dynamicToolCall item. */
  toolCallId: string;
  name: string;
  args: unknown;
}

/** The user's Codex install, as found by electron/codexCli.ts. */
export type CodexCliStatus = ClaudeCliStatus;

/** Renderer-side shapes for electron/antigravityHarness.ts. */
export interface AntigravityStartRequest extends ClaudeSessionConfig {
  key: string;
  systemPrompt: string;
  tools: ClaudeToolSpec[];
}

/** One user message as ACP content blocks. */
export type AntigravityUserContent = Array<
  { type: "text"; text: string } | { type: "image"; mimeType: string; data: string }
>;

export interface AntigravityToolCall {
  /** Opaque id main uses to route the result back. */
  callId: string;
  /** agy's id for the call; also on its tool_call update. */
  toolCallId: string;
  /** The OpenNetOps tool name (without agy's mcp_opennetops_ prefix). */
  name: string;
  args: unknown;
}

/** The user's agy install, as found by electron/antigravityCli.ts. */
export type AntigravityCliStatus = ClaudeCliStatus;

export interface Gns3Project {
  project_id: string;
  name: string;
  status: string;
}

export interface Gns3ConnectResult {
  url: string;
  version: string;
  projects: Gns3Project[];
}

export type VaultUnlockResult = { ok: true; refs: string[] } | { ok: false; error: string };

export interface Api {
  /** Default harness for new threads (each thread keeps its own). */
  harness: {
    getDefault(): Promise<AgentHarness>;
    setDefault(harness: AgentHarness): Promise<void>;
  };
  claude: {
    start(req: ClaudeStartRequest): Promise<{ resumed: boolean }>;
    send(key: string, uuid: string, content: ClaudeUserContent): Promise<void>;
    interrupt(key: string): Promise<void>;
    configure(key: string, config: ClaudeSessionConfig): Promise<void>;
    close(key: string): Promise<void>;
    toolResult(key: string, callId: string, result: ClaudeToolResult): Promise<void>;
    complete(req: { system: string; user: string }): Promise<ClaudeCompletion | null>;
    /** Find and check the Claude Code executable (`force` skips the cache). */
    cliStatus(force?: boolean): Promise<ClaudeCliStatus>;
    /** Forget a picked executable and auto-detect again. (A specific path can
     *  only be chosen through pickCliPath's dialog.) */
    useAutoDetect(): Promise<ClaudeCliStatus>;
    /** File dialog to locate the executable; null if cancelled. */
    pickCliPath(): Promise<ClaudeCliStatus | null>;
    /** Raw SDKMessage frames for session `key`. */
    onEvent(cb: (key: string, message: unknown) => void): () => void;
    onToolCall(cb: (key: string, call: ClaudeToolCall) => void): () => void;
    /** The Claude Code process for `key` exited; `error` is null on a clean exit. */
    onClosed(cb: (key: string, error: string | null) => void): () => void;
  };
  codex: {
    start(req: CodexStartRequest): Promise<{ resumed: boolean }>;
    send(key: string, clientId: string, input: CodexUserInput): Promise<void>;
    /** Have Codex compact the thread's context. */
    compact(key: string): Promise<void>;
    interrupt(key: string): Promise<void>;
    configure(key: string, config: ClaudeSessionConfig): Promise<void>;
    close(key: string): Promise<void>;
    toolResult(key: string, callId: string, result: ClaudeToolResult): Promise<void>;
    complete(req: { system: string; user: string }): Promise<ClaudeCompletion | null>;
    cliStatus(force?: boolean): Promise<CodexCliStatus>;
    useAutoDetect(): Promise<CodexCliStatus>;
    pickCliPath(): Promise<CodexCliStatus | null>;
    /** Raw app-server notifications for session `key`'s thread. */
    onEvent(cb: (key: string, method: string, params: unknown) => void): () => void;
    onToolCall(cb: (key: string, call: CodexToolCall) => void): () => void;
    /** The app-server process exited; `error` is null on a clean exit. */
    onClosed(cb: (key: string, error: string | null) => void): () => void;
    /** The chat's Codex thread couldn't be resumed and a new one was started. */
    onThreadReset(cb: (key: string) => void): () => void;
  };
  antigravity: {
    start(req: AntigravityStartRequest): Promise<{ resumed: boolean }>;
    send(key: string, content: AntigravityUserContent): Promise<void>;
    /** Have agy compact the session's context. */
    compact(key: string): Promise<void>;
    interrupt(key: string): Promise<void>;
    configure(key: string, config: ClaudeSessionConfig): Promise<void>;
    close(key: string): Promise<void>;
    toolResult(key: string, callId: string, result: ClaudeToolResult): Promise<void>;
    complete(req: { system: string; user: string }): Promise<ClaudeCompletion | null>;
    cliStatus(force?: boolean): Promise<AntigravityCliStatus>;
    useAutoDetect(): Promise<AntigravityCliStatus>;
    pickCliPath(): Promise<AntigravityCliStatus | null>;
    /** For session `key`: "update" (an ACP session/update), "end" (the turn
     *  ended: { stopReason, usage }) or "error" ({ message }). */
    onEvent(cb: (key: string, kind: string, payload: unknown) => void): () => void;
    onToolCall(cb: (key: string, call: AntigravityToolCall) => void): () => void;
    /** The agy process exited; `error` is null on a clean exit. */
    onClosed(cb: (key: string, error: string | null) => void): () => void;
    /** The chat's agy session couldn't be resumed and a new one was started. */
    onSessionReset(cb: (key: string) => void): () => void;
  };
  getSidecar(): Promise<SidecarInfo>;
  openTopologyFile(): Promise<OpenedFile | null>;
  saveTopology(doc: unknown, defaultName?: string): Promise<string | null>;
  saveTopologyAs(doc: unknown, defaultName?: string): Promise<string | null>;
  resetTopologyPath(): void;
  /** Open the bundled example topology as an unsaved project. */
  openExampleTopology(): Promise<OpenedFile>;
  /** Open a known .onops file without a dialog (e.g. jumping to a thread that
   *  belongs to another topology). Does not broadcast topology:opened, so no
   *  fresh chat is started. */
  openTopologyPath(path: string): Promise<OpenedFile>;
  appInfo(): Promise<{ version: string; logsDir: string }>;
  openLogsFolder(): Promise<void>;
  theme: {
    /** The saved theme choice; the main process applies it to the whole app. */
    getPreference(): Promise<ThemePreference>;
    setPreference(theme: ThemePreference): Promise<void>;
  };
  /** Pick the Vault file in a native dialog; main approves what is picked.
   *  `suggested` only sets where the dialog starts. */
  pickCredPath(suggested?: string): Promise<string | null>;
  /** The Vault path main remembered from the last successful unlock. */
  rememberedCredPath(): Promise<string | null>;
  /** Unlock (or create) the Vault at a path main approved. */
  unlockCreds(path: string, password: string, createIfMissing: boolean): Promise<VaultUnlockResult>;
  chats: {
    list(): Promise<ChatSessionRecord[]>;
    save(session: ChatSessionRecord): Promise<void>;
    remove(id: string): Promise<void>;
    rebindPath(oldPath: string | null, newPath: string): Promise<void>;
  };
  operations: {
    list(): Promise<OperationRecord[]>;
    save(record: OperationRecord): Promise<void>;
    saveMany?(records: OperationRecord[]): Promise<void>;
    remove(id: string): Promise<void>;
    removeMany?(ids: string[]): Promise<void>;
    rebindPath(oldPath: string | null, newPath: string): Promise<void>;
  };
  settings: {
    /** Model settings are kept per harness. */
    get(harness: AgentHarness): Promise<ModelSettings>;
    setSelectedModel(model: ModelOptionRecord, harness: AgentHarness): Promise<void>;
    setFavoriteModels(models: ModelOptionRecord[], harness: AgentHarness): Promise<void>;
    setThinkingLevel(level: ThinkingLevel, harness: AgentHarness): Promise<void>;
    /** Whether an OpenRouter key is configured. The key itself is never
     *  returned to the renderer. */
    getApiKeyStatus(): Promise<{ hasKey: boolean }>;
    setApiKey(key: string): Promise<void>;
    clearApiKey(): Promise<void>;
  };
  models: {
    /** Models for `harness`. pi: OpenRouter's tool-capable models, cached for
     *  10 minutes unless `force`, falling back to the last copy saved on disk
     *  (empty if there has never been one). claude: the models the user's
     *  Claude Code login offers. */
    catalog(force: boolean, harness: AgentHarness): Promise<CatalogSnapshot>;
  };
  gns3: {
    /** The last GNS3 server connected to (never includes the password). */
    getProfile(): Promise<{ url: string; username: string; hasPassword: boolean } | null>;
    /** Connect the sidecar to a GNS3 server. Omit `password` to reuse the
     *  remembered one for the same server and user. Rejects with the
     *  server's error message. */
    connect(req: {
      url: string;
      username: string;
      password?: string;
      remember: boolean;
    }): Promise<Gns3ConnectResult>;
    forget(): Promise<void>;
  };
  onTopologyOpened(cb: (path: string) => void): () => void;
  /** The sidecar crashed and main is respawning it. */
  onSidecarDown(cb: () => void): () => void;
  /** A respawned sidecar announced; rebuild the client with the new info. */
  onSidecarRestarted(cb: (info: SidecarInfo) => void): () => void;
  /** The sidecar could not be (re)started. */
  onSidecarFailed(cb: (message: string) => void): () => void;
  /** Report unsaved topology changes to main (window-close prompt). */
  setTopologyDirty(dirty: boolean): void;
}

declare global {
  interface Window {
    api: Api;
  }
}
