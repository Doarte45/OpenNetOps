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
  settings: {
    get(): Promise<ModelSettings>;
    setSelectedModel(id: string): Promise<void>;
    setCustomModels(models: ModelOptionRecord[]): Promise<void>;
    setThinkingLevel(level: ThinkingLevel): Promise<void>;
  };
  models: {
    /** Probe the live OpenRouter catalog for whether `id` supports reasoning.
     *  Returns null if the id is unknown or the catalog can't be reached. */
    supportsReasoning(id: string): Promise<boolean | null>;
  };
  onTopologyOpened(cb: (path: string) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
