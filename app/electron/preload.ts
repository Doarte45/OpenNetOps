import { contextBridge, ipcRenderer } from "electron";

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
  titleGenerated?: boolean;
}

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
  batches: unknown[] | null;
  error?: string;
}

const api = {
  getSidecar: (): Promise<SidecarInfo> => ipcRenderer.invoke("sidecar:info"),
  openTopologyFile: (): Promise<OpenedFile | null> => ipcRenderer.invoke("dialog:openTopology"),
  saveTopology: (doc: unknown, defaultName?: string): Promise<string | null> =>
    ipcRenderer.invoke("topology:save", doc, defaultName),
  saveTopologyAs: (doc: unknown, defaultName?: string): Promise<string | null> =>
    ipcRenderer.invoke("topology:saveAs", doc, defaultName),
  resetTopologyPath: (): void => ipcRenderer.send("topology:reset"),
  pickCredPath: (): Promise<string | null> => ipcRenderer.invoke("dialog:credPath"),
  chats: {
    list: (): Promise<ChatSessionRecord[]> => ipcRenderer.invoke("chats:list"),
    save: (session: ChatSessionRecord): Promise<void> =>
      ipcRenderer.invoke("chats:save", session),
    remove: (id: string): Promise<void> => ipcRenderer.invoke("chats:delete", id),
    rebindPath: (oldPath: string | null, newPath: string): Promise<void> =>
      ipcRenderer.invoke("chats:rebindPath", oldPath, newPath),
  },
  operations: {
    list: (): Promise<OperationRecord[]> => ipcRenderer.invoke("operations:list"),
    save: (record: OperationRecord): Promise<void> =>
      ipcRenderer.invoke("operations:save", record),
    remove: (id: string): Promise<void> => ipcRenderer.invoke("operations:delete", id),
    rebindPath: (oldPath: string | null, newPath: string): Promise<void> =>
      ipcRenderer.invoke("operations:rebindPath", oldPath, newPath),
  },
  settings: {
    get: (): Promise<ModelSettings> => ipcRenderer.invoke("settings:get"),
    setSelectedModel: (id: string): Promise<void> =>
      ipcRenderer.invoke("settings:setSelectedModel", id),
    setCustomModels: (models: ModelOptionRecord[]): Promise<void> =>
      ipcRenderer.invoke("settings:setCustomModels", models),
    setThinkingLevel: (level: ThinkingLevel): Promise<void> =>
      ipcRenderer.invoke("settings:setThinkingLevel", level),
    getApiKeyStatus: (): Promise<{ hasKey: boolean }> =>
      ipcRenderer.invoke("settings:getApiKeyStatus"),
    setApiKey: (key: string): Promise<void> =>
      ipcRenderer.invoke("settings:setApiKey", key),
    clearApiKey: (): Promise<void> => ipcRenderer.invoke("settings:clearApiKey"),
  },
  models: {
    supportsReasoning: (id: string): Promise<boolean | null> =>
      ipcRenderer.invoke("models:supportsReasoning", id),
  },
  /** Subscribe to "a topology file was opened in main". Returns an unsubscribe. */
  onTopologyOpened: (cb: (path: string) => void): (() => void) => {
    const handler = (_e: unknown, path: string) => cb(path);
    ipcRenderer.on("topology:opened", handler);
    return () => ipcRenderer.removeListener("topology:opened", handler);
  },
};

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;
