import { contextBridge, ipcRenderer } from "electron";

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
  titleGenerated?: boolean;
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
  /** Subscribe to "a topology file was opened in main". Returns an unsubscribe. */
  onTopologyOpened: (cb: (path: string) => void): (() => void) => {
    const handler = (_e: unknown, path: string) => cb(path);
    ipcRenderer.on("topology:opened", handler);
    return () => ipcRenderer.removeListener("topology:opened", handler);
  },
};

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;
