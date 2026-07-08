export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  path: string;
  contents: string;
}

export interface ModelOptionRecord {
  id: string;
  name: string;
  builtin: boolean;
  reasoning: boolean;
}

export type ThinkingLevel = "off" | "low" | "medium" | "high";

export interface ModelSettings {
  selectedModelId: string;
  customModels: ModelOptionRecord[];
  thinkingLevel: ThinkingLevel;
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
export interface OperationRecord {
  id: string;
  topologyPath: string | null;
  startedAt: number;
  durationMs: number;
  source: "agent" | "quick_action";
  request: string;
  approval: "approved" | "rejected" | "not_required";
  devices: string[];
  status: "ok" | "partial" | "failed" | "rejected";
  /** Full per-device results; null when rejected or when execute threw. */
  batches: OperationBatchResult[] | null;
  /** Top-level error if sidecar.execute threw before producing batches. */
  error?: string;
}

export interface Api {
  getSidecar(): Promise<SidecarInfo>;
  openTopologyFile(): Promise<OpenedFile | null>;
  saveTopology(doc: unknown, defaultName?: string): Promise<string | null>;
  saveTopologyAs(doc: unknown, defaultName?: string): Promise<string | null>;
  resetTopologyPath(): void;
  pickCredPath(): Promise<string | null>;
  chats: {
    list(): Promise<ChatSessionRecord[]>;
    save(session: ChatSessionRecord): Promise<void>;
    remove(id: string): Promise<void>;
    rebindPath(oldPath: string | null, newPath: string): Promise<void>;
  };
  operations: {
    list(): Promise<OperationRecord[]>;
    save(record: OperationRecord): Promise<void>;
    remove(id: string): Promise<void>;
    rebindPath(oldPath: string | null, newPath: string): Promise<void>;
  };
  settings: {
    get(): Promise<ModelSettings>;
    setSelectedModel(id: string): Promise<void>;
    setCustomModels(models: ModelOptionRecord[]): Promise<void>;
    setThinkingLevel(level: ThinkingLevel): Promise<void>;
    /** Whether an OpenRouter key is configured. The key itself is never
     *  returned to the renderer. */
    getApiKeyStatus(): Promise<{ hasKey: boolean }>;
    setApiKey(key: string): Promise<void>;
    clearApiKey(): Promise<void>;
  };
  models: {
    /** Probe the live OpenRouter catalog for whether `id` supports reasoning.
     *  Returns null if the id is unknown or the catalog can't be reached. */
    supportsReasoning(id: string): Promise<boolean | null>;
  };
  onTopologyOpened(cb: (path: string) => void): () => void;
  /** The sidecar crashed and main is respawning it. */
  onSidecarDown(cb: () => void): () => void;
  /** A respawned sidecar announced; rebuild the client with the new info. */
  onSidecarRestarted(cb: (info: SidecarInfo) => void): () => void;
  /** The sidecar could not be (re)started. */
  onSidecarFailed(cb: (message: string) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
