export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  path: string;
  contents: string;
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
  onTopologyOpened(cb: (path: string) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
