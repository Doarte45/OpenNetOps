import { contextBridge, ipcRenderer } from "electron";
import type { Api, AppUpdateStatus, CliHarnessApi, SidecarInfo } from "../src/types/api";

const invoke = ipcRenderer.invoke.bind(ipcRenderer);

/** Subscribe to a main → renderer event; returns an unsubscribe. */
function on<A extends unknown[]>(channel: string) {
  return (cb: (...args: A) => void) => {
    const handler = (_e: unknown, ...args: A) => cb(...args);
    ipcRenderer.on(channel, handler);
    return () => void ipcRenderer.removeListener(channel, handler);
  };
}

/** One CLI harness's IPC: every channel is "<harness>:<name>", served by
 *  electron/cliHarnessIpc.ts. Api narrows the send/event/tool-call shapes. */
function cliHarnessApi(h: string): CliHarnessApi<never[], never[], never> {
  return {
    start: (req) => invoke(`${h}:start`, req),
    send: (key, ...args) => invoke(`${h}:send`, key, ...args),
    compact: (key) => invoke(`${h}:compact`, key),
    interrupt: (key) => invoke(`${h}:interrupt`, key),
    configure: (key, config) => invoke(`${h}:configure`, key, config),
    close: (key) => invoke(`${h}:close`, key),
    toolResult: (key, callId, result) => invoke(`${h}:toolResult`, key, callId, result),
    complete: (req) => invoke(`${h}:complete`, req),
    cliStatus: (force) => invoke(`${h}:cliStatus`, force),
    useAutoDetect: () => invoke(`${h}:useAutoDetect`),
    pickCliPath: () => invoke(`${h}:pickCliPath`),
    onEvent: on<[key: string, ...args: never[]]>(`${h}:event`),
    onToolCall: on<[key: string, call: never]>(`${h}:toolCall`),
    onClosed: on<[key: string, error: string | null]>(`${h}:closed`),
    onReset: on<[key: string]>(`${h}:reset`),
  };
}

// Signatures and docs live on Api (src/types/api.d.ts).
const api: Api = {
  harness: {
    getDefault: () => invoke("harness:getDefault"),
    setDefault: (h) => invoke("harness:setDefault", h),
    auth: (h) => invoke("harness:auth", h),
  },
  claude: cliHarnessApi("claude"),
  codex: cliHarnessApi("codex"),
  antigravity: cliHarnessApi("antigravity"),
  getSidecar: () => invoke("sidecar:info"),
  openTopologyFile: () => invoke("dialog:openTopology"),
  saveTopology: (doc, defaultName) => invoke("topology:save", doc, defaultName),
  saveTopologyAs: (doc, defaultName) => invoke("topology:saveAs", doc, defaultName),
  topologyLoaded: (openId) => ipcRenderer.send("topology:loaded", openId),
  resetTopologyPath: () => ipcRenderer.send("topology:reset"),
  openExampleTopology: () => invoke("topology:openExample"),
  openTopologyPath: (path) => invoke("topology:openPath", path),
  appInfo: () => invoke("app:info"),
  openLogsFolder: () => invoke("app:openLogs"),
  openDataFolder: () => invoke("app:openData"),
  update: {
    settings: () => invoke("update:settings"),
    setAuto: (auto) => invoke("update:setAuto", auto),
    status: () => invoke("update:status"),
    check: () => invoke("update:check"),
    download: () => invoke("update:download"),
    cancelDownload: () => invoke("update:cancelDownload"),
    install: () => invoke("update:install"),
    openRelease: () => invoke("update:openRelease"),
    onStatus: on<[status: AppUpdateStatus]>("update:status"),
  },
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
  onSidecarDown: on<[]>("sidecar:down"),
  onSidecarRestarted: on<[info: SidecarInfo]>("sidecar:restarted"),
  onSidecarFailed: on<[message: string]>("sidecar:failed"),
};

contextBridge.exposeInMainWorld("api", api);
