import { contextBridge, ipcRenderer } from "electron";
import type { Api, SidecarInfo } from "../src/types/api";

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
    get: () => invoke("settings:get"),
    setSelectedModel: (model) => invoke("settings:setSelectedModel", model),
    setFavoriteModels: (models) => invoke("settings:setFavoriteModels", models),
    setThinkingLevel: (level) => invoke("settings:setThinkingLevel", level),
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
    catalog: (force) => invoke("models:catalog", force),
  },
  setTopologyDirty: (dirty) => ipcRenderer.send("topology:setDirty", dirty),
  onTopologyOpened: on<[path: string]>("topology:opened"),
  onSidecarDown: on<[]>("sidecar:down"),
  onSidecarRestarted: on<[info: SidecarInfo]>("sidecar:restarted"),
  onSidecarFailed: on<[message: string]>("sidecar:failed"),
};

contextBridge.exposeInMainWorld("api", api);
