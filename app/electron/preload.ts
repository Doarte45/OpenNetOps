import { contextBridge, ipcRenderer } from "electron";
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
  legacy?: boolean;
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
  harness?: "claude" | "codex" | "antigravity" | "pi";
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

/** Subscribe to a per-session channel from main; `key` is the chat id. */
function onKeyed<T extends unknown[]>(channel: string, cb: (key: string, ...args: T) => void) {
  const handler = (_e: unknown, key: string, ...args: T) => cb(key, ...args);
  ipcRenderer.on(channel, handler as never);
  return () => ipcRenderer.removeListener(channel, handler as never);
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
  harness: {
    getDefault: (): Promise<"claude" | "codex" | "antigravity" | "pi"> => ipcRenderer.invoke("harness:getDefault"),
    setDefault: (h: "claude" | "codex" | "antigravity" | "pi"): Promise<void> => ipcRenderer.invoke("harness:setDefault", h),
  },
  claude: {
    start: (req: unknown): Promise<{ resumed: boolean }> => ipcRenderer.invoke("claude:start", req),
    send: (key: string, uuid: string, content: unknown): Promise<void> =>
      ipcRenderer.invoke("claude:send", key, uuid, content),
    interrupt: (key: string): Promise<void> => ipcRenderer.invoke("claude:interrupt", key),
    configure: (key: string, config: unknown): Promise<void> =>
      ipcRenderer.invoke("claude:configure", key, config),
    close: (key: string): Promise<void> => ipcRenderer.invoke("claude:close", key),
    toolResult: (key: string, callId: string, result: unknown): Promise<void> =>
      ipcRenderer.invoke("claude:toolResult", key, callId, result),
    complete: (req: unknown): Promise<unknown> => ipcRenderer.invoke("claude:complete", req),
    cliStatus: (force?: boolean): Promise<unknown> => ipcRenderer.invoke("claude:cliStatus", force),
    useAutoDetect: (): Promise<unknown> => ipcRenderer.invoke("claude:useAutoDetect"),
    pickCliPath: (): Promise<unknown> => ipcRenderer.invoke("claude:pickCliPath"),
    onEvent: (cb: (key: string, message: unknown) => void) => onKeyed("claude:event", cb),
    onToolCall: (cb: (key: string, call: unknown) => void) => onKeyed("claude:toolCall", cb),
    onClosed: (cb: (key: string, error: string | null) => void) => onKeyed("claude:closed", cb),
  },
  codex: {
    start: (req: unknown): Promise<{ resumed: boolean }> => ipcRenderer.invoke("codex:start", req),
    send: (key: string, clientId: string, input: unknown): Promise<void> =>
      ipcRenderer.invoke("codex:send", key, clientId, input),
    compact: (key: string): Promise<void> => ipcRenderer.invoke("codex:compact", key),
    interrupt: (key: string): Promise<void> => ipcRenderer.invoke("codex:interrupt", key),
    configure: (key: string, config: unknown): Promise<void> =>
      ipcRenderer.invoke("codex:configure", key, config),
    close: (key: string): Promise<void> => ipcRenderer.invoke("codex:close", key),
    toolResult: (key: string, callId: string, result: unknown): Promise<void> =>
      ipcRenderer.invoke("codex:toolResult", key, callId, result),
    complete: (req: unknown): Promise<unknown> => ipcRenderer.invoke("codex:complete", req),
    cliStatus: (force?: boolean): Promise<unknown> => ipcRenderer.invoke("codex:cliStatus", force),
    useAutoDetect: (): Promise<unknown> => ipcRenderer.invoke("codex:useAutoDetect"),
    pickCliPath: (): Promise<unknown> => ipcRenderer.invoke("codex:pickCliPath"),
    onEvent: (cb: (key: string, method: string, params: unknown) => void) => onKeyed("codex:event", cb),
    onToolCall: (cb: (key: string, call: unknown) => void) => onKeyed("codex:toolCall", cb),
    onClosed: (cb: (key: string, error: string | null) => void) => onKeyed("codex:closed", cb),
    onThreadReset: (cb: (key: string) => void) => onKeyed("codex:threadReset", cb),
  },
  antigravity: {
    start: (req: unknown): Promise<{ resumed: boolean }> => ipcRenderer.invoke("antigravity:start", req),
    send: (key: string, content: unknown): Promise<void> => ipcRenderer.invoke("antigravity:send", key, content),
    compact: (key: string): Promise<void> => ipcRenderer.invoke("antigravity:compact", key),
    interrupt: (key: string): Promise<void> => ipcRenderer.invoke("antigravity:interrupt", key),
    configure: (key: string, config: unknown): Promise<void> =>
      ipcRenderer.invoke("antigravity:configure", key, config),
    close: (key: string): Promise<void> => ipcRenderer.invoke("antigravity:close", key),
    toolResult: (key: string, callId: string, result: unknown): Promise<void> =>
      ipcRenderer.invoke("antigravity:toolResult", key, callId, result),
    complete: (req: unknown): Promise<unknown> => ipcRenderer.invoke("antigravity:complete", req),
    cliStatus: (force?: boolean): Promise<unknown> => ipcRenderer.invoke("antigravity:cliStatus", force),
    useAutoDetect: (): Promise<unknown> => ipcRenderer.invoke("antigravity:useAutoDetect"),
    pickCliPath: (): Promise<unknown> => ipcRenderer.invoke("antigravity:pickCliPath"),
    onEvent: (cb: (key: string, kind: string, payload: unknown) => void) => onKeyed("antigravity:event", cb),
    onToolCall: (cb: (key: string, call: unknown) => void) => onKeyed("antigravity:toolCall", cb),
    onClosed: (cb: (key: string, error: string | null) => void) => onKeyed("antigravity:closed", cb),
    onSessionReset: (cb: (key: string) => void) => onKeyed("antigravity:sessionReset", cb),
  },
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
    get: (harness: "claude" | "codex" | "antigravity" | "pi"): Promise<ModelSettings> =>
      ipcRenderer.invoke("settings:get", harness),
    setSelectedModel: (model: ModelOptionRecord, harness: "claude" | "codex" | "antigravity" | "pi"): Promise<void> =>
      ipcRenderer.invoke("settings:setSelectedModel", model, harness),
    setFavoriteModels: (models: ModelOptionRecord[], harness: "claude" | "codex" | "antigravity" | "pi"): Promise<void> =>
      ipcRenderer.invoke("settings:setFavoriteModels", models, harness),
    setThinkingLevel: (level: ThinkingLevel, harness: "claude" | "codex" | "antigravity" | "pi"): Promise<void> =>
      ipcRenderer.invoke("settings:setThinkingLevel", level, harness),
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
    catalog: (force: boolean, harness: "claude" | "codex" | "antigravity" | "pi"): Promise<CatalogSnapshot> =>
      ipcRenderer.invoke("models:catalog", force, harness),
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
