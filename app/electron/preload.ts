import { contextBridge, ipcRenderer } from "electron";
import type { ThemePreference } from "./window";
import type { VaultUnlockResult } from "./vaultPaths";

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
  reasoning: boolean;
  vision: boolean;
}

export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelSettings {
  selectedModel: ModelOptionRecord;
  favoriteModels: ModelOptionRecord[];
  thinkingLevel: ThinkingLevel;
}

export interface CatalogModel {
  id: string;
  name: string;
  created: number;
  contextLength: number | null;
  maxOutput: number | null;
  reasoning: boolean;
  reasoningEfforts: string[] | null;
  reasoningDefault: string | null;
  reasoningMandatory: boolean;
  reasoningDefaultEnabled: boolean | null;
  vision: boolean;
  inputPrice: number | null;
  outputPrice: number | null;
  cacheReadPrice: number | null;
  cacheWritePrice: number | null;
}

export interface CatalogSnapshot {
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
  titleGenerated?: boolean;
  carriedUsage?: { input: number; output: number; cost: number };
  status?: "open" | "settled";
  settledAt?: number;
}

export interface OperationRecord {
  id: string;
  topologyPath: string | null;
  startedAt: number;
  durationMs: number;
  source: "agent" | "quick_action" | "state_check";
  request: string;
  approval: "approved" | "rejected" | "not_required";
  devices: string[];
  status: "ok" | "partial" | "failed" | "rejected";
  batches: unknown[] | null;
  error?: string;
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

const api = {
  getSidecar: (): Promise<SidecarInfo> => ipcRenderer.invoke("sidecar:info"),
  openTopologyFile: (): Promise<OpenedFile | null> => ipcRenderer.invoke("dialog:openTopology"),
  saveTopology: (doc: unknown, defaultName?: string): Promise<string | null> =>
    ipcRenderer.invoke("topology:save", doc, defaultName),
  saveTopologyAs: (doc: unknown, defaultName?: string): Promise<string | null> =>
    ipcRenderer.invoke("topology:saveAs", doc, defaultName),
  resetTopologyPath: (): void => ipcRenderer.send("topology:reset"),
  openExampleTopology: (): Promise<OpenedFile> => ipcRenderer.invoke("topology:openExample"),
  openTopologyPath: (path: string): Promise<OpenedFile> =>
    ipcRenderer.invoke("topology:openPath", path),
  appInfo: (): Promise<{ version: string; logsDir: string }> => ipcRenderer.invoke("app:info"),
  openLogsFolder: (): Promise<void> => ipcRenderer.invoke("app:openLogs"),
  theme: {
    /** The saved theme choice; the main process applies it to the whole app. */
    getPreference: (): Promise<ThemePreference> => ipcRenderer.invoke("theme:getPreference"),
    setPreference: (theme: ThemePreference): Promise<void> => ipcRenderer.invoke("theme:setPreference", theme),
  },
  pickCredPath: (suggested?: string): Promise<string | null> =>
    ipcRenderer.invoke("dialog:credPath", suggested),
  rememberedCredPath: (): Promise<string | null> => ipcRenderer.invoke("vault:remembered"),
  unlockCreds: (path: string, password: string, createIfMissing: boolean): Promise<VaultUnlockResult> =>
    ipcRenderer.invoke("vault:unlock", path, password, createIfMissing),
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
    setSelectedModel: (model: ModelOptionRecord): Promise<void> =>
      ipcRenderer.invoke("settings:setSelectedModel", model),
    setFavoriteModels: (models: ModelOptionRecord[]): Promise<void> =>
      ipcRenderer.invoke("settings:setFavoriteModels", models),
    setThinkingLevel: (level: ThinkingLevel): Promise<void> =>
      ipcRenderer.invoke("settings:setThinkingLevel", level),
    getApiKeyStatus: (): Promise<{ hasKey: boolean }> =>
      ipcRenderer.invoke("settings:getApiKeyStatus"),
    setApiKey: (key: string): Promise<void> =>
      ipcRenderer.invoke("settings:setApiKey", key),
    clearApiKey: (): Promise<void> => ipcRenderer.invoke("settings:clearApiKey"),
  },
  gns3: {
    /** The last server connected to, if any (never includes the password). */
    getProfile: (): Promise<{ url: string; username: string; hasPassword: boolean } | null> =>
      ipcRenderer.invoke("gns3:getProfile"),
    /** Connect the sidecar to a GNS3 server. Omit `password` to reuse the
     *  remembered one for the same server and user. */
    connect: (req: {
      url: string;
      username: string;
      password?: string;
      remember: boolean;
    }): Promise<Gns3ConnectResult> => ipcRenderer.invoke("gns3:connect", req),
    forget: (): Promise<void> => ipcRenderer.invoke("gns3:forget"),
  },
  models: {
    catalog: (force?: boolean): Promise<CatalogSnapshot> =>
      ipcRenderer.invoke("models:catalog", force),
  },
  /** Tell main whether the open topology has unsaved changes, so closing the
   *  window can ask first. */
  setTopologyDirty: (dirty: boolean): void => ipcRenderer.send("topology:setDirty", dirty),
  /** Subscribe to "a topology file was opened in main". Returns an unsubscribe. */
  onTopologyOpened: (cb: (path: string) => void): (() => void) => {
    const handler = (_e: unknown, path: string) => cb(path);
    ipcRenderer.on("topology:opened", handler);
    return () => ipcRenderer.removeListener("topology:opened", handler);
  },
  /** Subscribe to "the sidecar crashed and is being respawned". */
  onSidecarDown: (cb: () => void): (() => void) => {
    const handler = () => cb();
    ipcRenderer.on("sidecar:down", handler);
    return () => ipcRenderer.removeListener("sidecar:down", handler);
  },
  /** Subscribe to "a respawned sidecar is ready on a new port/token". */
  onSidecarRestarted: (cb: (info: SidecarInfo) => void): (() => void) => {
    const handler = (_e: unknown, info: SidecarInfo) => cb(info);
    ipcRenderer.on("sidecar:restarted", handler);
    return () => ipcRenderer.removeListener("sidecar:restarted", handler);
  },
  /** Subscribe to "the sidecar could not be (re)started". */
  onSidecarFailed: (cb: (message: string) => void): (() => void) => {
    const handler = (_e: unknown, message: string) => cb(message);
    ipcRenderer.on("sidecar:failed", handler);
    return () => ipcRenderer.removeListener("sidecar:failed", handler);
  },
};

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;
