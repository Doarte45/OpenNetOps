import type { AgentHarness, CliHarness } from "./harness";
import type { ThemePreference } from "./theme";

export type { AgentHarness };

export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  /** Where Save will write it; null when it opens as an unsaved Topology. */
  path: string | null;
  contents: string;
  /** Handed back through topologyLoaded once the file is on the canvas. */
  openId: number;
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


// Shapes every CLI harness (Claude Code, Codex, Antigravity) shares between
// the renderer and its main half (electron/*Harness.ts).

/** A renderer AgentTool, minus execute(): its JSON Schema comes from TypeBox. */
export interface CliToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface CliSessionConfig {
  /** A model id from the harness's catalog. */
  model: string;
  thinkingLevel: ThinkingLevel;
}

export interface CliStartRequest extends CliSessionConfig {
  /** Thread id. Claude Code uses it as its own session id; Codex and agy pick
   *  their own ids, which main maps to this one. */
  key: string;
  systemPrompt: string;
  tools: CliToolSpec[];
}

export interface CliToolResult {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}

/** A one-shot completion (Thread titles, summaries) run through the CLI. */
export interface CliCompleteRequest {
  system: string;
  user: string;
}

export interface CliCompletion {
  text: string;
  usage: { input: number; output: number; cost: number };
}

/** Where a CLI path came from: picked by the user, found on PATH, or found in
 *  an installer's default location. */
export type CliSource = "configured" | "path" | "default";

/** The user's install of a harness's CLI, as found by electron/cliLocator.ts. */
export type CliStatus =
  | {
      state: "ok";
      path: string;
      version: string;
      /** The version OpenNetOps was tested with. */
      tested: string;
      source: CliSource;
      /** Not the version the harness was tested with (older, or for
       *  Antigravity any other version). */
      outdated: boolean;
    }
  | { state: "missing"; searched: string[] }
  | { state: "invalid"; path: string; source: CliSource; error: string };

/** Whether a CLI harness's login works; `detail` is shown as is. */
export interface HarnessAuth {
  state: "signedIn" | "signedOut" | "error";
  detail: string;
}

/** Anthropic content blocks for one user message (text + base64 images). */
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

/** The IPC surface of one CLI harness (preload's cliHarnessApi). `Send` is
 *  what send() takes after the thread key, `Event` what onEvent's callback
 *  gets after it, `Call` a tool call main forwards to the renderer. */
export interface CliHarnessApi<Send extends unknown[], Event extends unknown[], Call> {
  /** Set up thread `req.key`; `resumed` says whether the CLI still has its
   *  conversation. */
  start(req: CliStartRequest): Promise<{ resumed: boolean }>;
  send(key: string, ...args: Send): Promise<void>;
  /** Have the CLI compact the thread's context. */
  compact(key: string): Promise<void>;
  interrupt(key: string): Promise<void>;
  configure(key: string, config: CliSessionConfig): Promise<void>;
  close(key: string): Promise<void>;
  toolResult(key: string, callId: string, result: CliToolResult): Promise<void>;
  complete(req: CliCompleteRequest): Promise<CliCompletion | null>;
  /** Find and check the CLI executable (`force` skips the cache). */
  cliStatus(force?: boolean): Promise<CliStatus>;
  /** Forget a picked executable and auto-detect again. (A specific path can
   *  only be chosen through pickCliPath's dialog.) */
  useAutoDetect(): Promise<CliStatus>;
  /** File dialog to locate the executable; null if cancelled. */
  pickCliPath(): Promise<CliStatus | null>;
  onEvent(cb: (key: string, ...args: Event) => void): () => void;
  onToolCall(cb: (key: string, call: Call) => void): () => void;
  /** The CLI process serving thread `key` exited; `error` is null on a
   *  clean exit. */
  onClosed(cb: (key: string, error: string | null) => void): () => void;
  /** The thread's CLI conversation couldn't be resumed and a new one was
   *  started. */
  onReset(cb: (key: string) => void): () => void;
}

/** How this copy of the app was installed (electron/appUpdater.ts). */
export type InstallFormat = "nsis" | "portable" | "appimage" | "deb";

/** The app update, as main's updater sees it. "ready": downloaded, waiting for
 *  the restart. "installing": quitting to install ("deb" first asks for the
 *  user's password). "failed": the download or install failed; retry or get
 *  it from the release page. */
export type AppUpdateStatus =
  | { state: "none" }
  | { state: "available"; version: string }
  | { state: "downloading"; version: string; percent: number }
  | { state: "ready"; version: string }
  | { state: "installing"; version: string }
  | { state: "failed"; version: string; message: string };

export interface AppUpdateSettings {
  /** False in dev runs, on unsupported platforms and when
   *  OPENNETOPS_DISABLE_UPDATES=1: no checks and no update UI. */
  enabled: boolean;
  /** Check at startup and every few hours. */
  auto: boolean;
  format: InstallFormat | null;
}

export type UpdateCheckOutcome =
  | { outcome: "current" }
  | { outcome: "available"; version: string }
  | { outcome: "error"; message: string };

export interface Api {
  /** Default harness for new threads (each thread keeps its own). */
  harness: {
    getDefault(): Promise<AgentHarness>;
    setDefault(harness: AgentHarness): Promise<void>;
    /** Check a CLI harness's login (Settings' "Test connection"). For
     *  Antigravity this signs in, which may open Google sign-in. */
    auth(harness: CliHarness): Promise<HarnessAuth>;
  };
  /** Claude Code. No compact (Claude compacts on a "/compact" message) and no
   *  reset (the thread id is the Claude Code session id). */
  claude: Omit<
    CliHarnessApi<[uuid: string, content: ClaudeUserContent], [message: unknown], ClaudeToolCall>,
    "compact" | "onReset"
  >;
  /** Codex. onEvent gets raw app-server notifications for the thread. */
  codex: CliHarnessApi<[clientId: string, input: CodexUserInput], [method: string, params: unknown], CodexToolCall>;
  /** Antigravity. onEvent gets "update" (an ACP session/update), "end" (the
   *  turn ended: { stopReason, usage }) or "error" ({ message }). */
  antigravity: CliHarnessApi<[content: AntigravityUserContent], [kind: string, payload: unknown], AntigravityToolCall>;
  getSidecar(): Promise<SidecarInfo>;
  openTopologyFile(): Promise<OpenedFile | null>;
  saveTopology(doc: unknown, defaultName?: string): Promise<string | null>;
  saveTopologyAs(doc: unknown, defaultName?: string): Promise<string | null>;
  /** The file opened as `openId` is on the canvas: Save writes to it from now
   *  on. Until this is called, Save keeps writing to the previous file. */
  topologyLoaded(openId: number): void;
  resetTopologyPath(): void;
  /** Open the bundled example topology as an unsaved project. */
  openExampleTopology(): Promise<OpenedFile>;
  /** Open a known .onops file without a dialog (e.g. jumping to a thread that
   *  belongs to another topology). */
  openTopologyPath(path: string): Promise<OpenedFile>;
  /** `dataDir` holds settings, threads and the Operation history. */
  appInfo(): Promise<{ version: string; logsDir: string; dataDir: string }>;
  openLogsFolder(): Promise<void>;
  openDataFolder(): Promise<void>;
  /** App updates from GitHub Releases (electron/appUpdater.ts). */
  update: {
    settings(): Promise<AppUpdateSettings>;
    setAuto(auto: boolean): Promise<void>;
    status(): Promise<AppUpdateStatus>;
    /** Check now, whatever the auto setting. */
    check(): Promise<UpdateCheckOutcome>;
    /** Download the available version; progress arrives through onStatus. */
    download(): Promise<void>;
    cancelDownload(): Promise<void>;
    /** Quit and install the downloaded update ("ready"). Main asks first if
     *  the topology has unsaved changes; false if the user kept them. */
    install(): Promise<boolean>;
    /** Open the release page of the version on offer. */
    openRelease(): Promise<void>;
    onStatus(cb: (status: AppUpdateStatus) => void): () => void;
  };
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
  /** The sidecar crashed and main is respawning it. */
  onSidecarDown(cb: () => void): () => void;
  /** A respawned sidecar announced; rebuild the client with the new info. */
  onSidecarRestarted(cb: (info: SidecarInfo) => void): () => void;
  /** The sidecar could not be (re)started. */
  onSidecarFailed(cb: (message: string) => void): () => void;
  /** Report unsaved topology changes to main (window-close prompt). */
  setTopologyDirty(dirty: boolean): void;
  /** Features this build can't offer (the site's web demo); absent in the
   *  desktop app. See src/lib/features.ts. */
  unavailable?: readonly AppFeature[];
}

/** What a build of the renderer may lack (src/lib/features.ts). */
export type AppFeature = "files" | "vault" | "gns3" | "terminal" | "settings" | "updates" | "harnesses" | "editing";

declare global {
  interface Window {
    api: Api;
  }
}
