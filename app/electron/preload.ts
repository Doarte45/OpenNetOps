import { contextBridge, ipcRenderer } from "electron";
import type {
  AntigravityToolCall,
  Api,
  ClaudeToolCall,
  CodexToolCall,
  SidecarInfo,
} from "../src/types/api";

const invoke = ipcRenderer.invoke.bind(ipcRenderer);

/** Subscribe to a main → renderer event; returns an unsubscribe. */
function on<A extends unknown[]>(channel: string) {
  return (cb: (...args: A) => void) => {
    const handler = (_e: unknown, ...args: A) => cb(...args);
    ipcRenderer.on(channel, handler);
    return () => void ipcRenderer.removeListener(channel, handler);
  };
}

// Signatures and docs live on Api (src/types/api.d.ts).
const api: Api = {
  harness: {
    getDefault: () => invoke("harness:getDefault"),
    setDefault: (h) => invoke("harness:setDefault", h),
  },
  claude: {
    start: (req) => invoke("claude:start", req),
    send: (key, uuid, content) => invoke("claude:send", key, uuid, content),
    interrupt: (key) => invoke("claude:interrupt", key),
    configure: (key, config) => invoke("claude:configure", key, config),
    close: (key) => invoke("claude:close", key),
    toolResult: (key, callId, result) => invoke("claude:toolResult", key, callId, result),
    complete: (req) => invoke("claude:complete", req),
    cliStatus: (force) => invoke("claude:cliStatus", force),
    useAutoDetect: () => invoke("claude:useAutoDetect"),
    pickCliPath: () => invoke("claude:pickCliPath"),
    onEvent: on<[key: string, message: unknown]>("claude:event"),
    onToolCall: on<[key: string, call: ClaudeToolCall]>("claude:toolCall"),
    onClosed: on<[key: string, error: string | null]>("claude:closed"),
  },
  codex: {
    start: (req) => invoke("codex:start", req),
    send: (key, clientId, input) => invoke("codex:send", key, clientId, input),
    compact: (key) => invoke("codex:compact", key),
    interrupt: (key) => invoke("codex:interrupt", key),
    configure: (key, config) => invoke("codex:configure", key, config),
    close: (key) => invoke("codex:close", key),
    toolResult: (key, callId, result) => invoke("codex:toolResult", key, callId, result),
    complete: (req) => invoke("codex:complete", req),
    cliStatus: (force) => invoke("codex:cliStatus", force),
    useAutoDetect: () => invoke("codex:useAutoDetect"),
    pickCliPath: () => invoke("codex:pickCliPath"),
    onEvent: on<[key: string, method: string, params: unknown]>("codex:event"),
    onToolCall: on<[key: string, call: CodexToolCall]>("codex:toolCall"),
    onClosed: on<[key: string, error: string | null]>("codex:closed"),
    onThreadReset: on<[key: string]>("codex:threadReset"),
  },
  antigravity: {
    start: (req) => invoke("antigravity:start", req),
    send: (key, content) => invoke("antigravity:send", key, content),
    compact: (key) => invoke("antigravity:compact", key),
    interrupt: (key) => invoke("antigravity:interrupt", key),
    configure: (key, config) => invoke("antigravity:configure", key, config),
    close: (key) => invoke("antigravity:close", key),
    toolResult: (key, callId, result) => invoke("antigravity:toolResult", key, callId, result),
    complete: (req) => invoke("antigravity:complete", req),
    cliStatus: (force) => invoke("antigravity:cliStatus", force),
    useAutoDetect: () => invoke("antigravity:useAutoDetect"),
    pickCliPath: () => invoke("antigravity:pickCliPath"),
    onEvent: on<[key: string, kind: string, payload: unknown]>("antigravity:event"),
    onToolCall: on<[key: string, call: AntigravityToolCall]>("antigravity:toolCall"),
    onClosed: on<[key: string, error: string | null]>("antigravity:closed"),
    onSessionReset: on<[key: string]>("antigravity:sessionReset"),
  },
  getSidecar: () => invoke("sidecar:info"),
  openTopologyFile: () => invoke("dialog:openTopology"),
  saveTopology: (doc, defaultName) => invoke("topology:save", doc, defaultName),
  saveTopologyAs: (doc, defaultName) => invoke("topology:saveAs", doc, defaultName),
  resetTopologyPath: () => ipcRenderer.send("topology:reset"),
  openExampleTopology: () => invoke("topology:openExample"),
  openTopologyPath: (path) => invoke("topology:openPath", path),
  appInfo: () => invoke("app:info"),
  openLogsFolder: () => invoke("app:openLogs"),
  theme: {
    getPreference: () => invoke("theme:getPreference"),
    setPreference: (theme) => invoke("theme:setPreference", theme),
  },
  pickCredPath: (suggested) => invoke("dialog:credPath", suggested),
  rememberedCredPath: () => invoke("vault:remembered"),
  unlockCreds: (path, password, createIfMissing) => invoke("vault:unlock", path, password, createIfMissing),
  chats: {
    list: () => invoke("chats:list"),
    save: (session) => invoke("chats:save", session),
    remove: (id) => invoke("chats:delete", id),
    rebindPath: (oldPath, newPath) => invoke("chats:rebindPath", oldPath, newPath),
  },
  operations: {
    list: () => invoke("operations:list"),
    save: (record) => invoke("operations:save", record),
    saveMany: (records) => invoke("operations:saveMany", records),
    remove: (id) => invoke("operations:delete", id),
    removeMany: (ids) => invoke("operations:deleteMany", ids),
    rebindPath: (oldPath, newPath) => invoke("operations:rebindPath", oldPath, newPath),
  },
  settings: {
    get: (harness) => invoke("settings:get", harness),
    setSelectedModel: (model, harness) => invoke("settings:setSelectedModel", model, harness),
    setFavoriteModels: (models, harness) => invoke("settings:setFavoriteModels", models, harness),
    setThinkingLevel: (level, harness) => invoke("settings:setThinkingLevel", level, harness),
    getApiKeyStatus: () => invoke("settings:getApiKeyStatus"),
    setApiKey: (key) => invoke("settings:setApiKey", key),
    clearApiKey: () => invoke("settings:clearApiKey"),
  },
  gns3: {
    getProfile: () => invoke("gns3:getProfile"),
    connect: (req) => invoke("gns3:connect", req),
    forget: () => invoke("gns3:forget"),
  },
  models: {
    catalog: (force, harness) => invoke("models:catalog", force, harness),
  },
  setTopologyDirty: (dirty) => ipcRenderer.send("topology:setDirty", dirty),
  onTopologyOpened: on<[path: string]>("topology:opened"),
  onSidecarDown: on<[]>("sidecar:down"),
  onSidecarRestarted: on<[info: SidecarInfo]>("sidecar:restarted"),
  onSidecarFailed: on<[message: string]>("sidecar:failed"),
};

contextBridge.exposeInMainWorld("api", api);
