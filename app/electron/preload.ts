import { contextBridge, ipcRenderer } from "electron";

export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  path: string;
  contents: string;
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
};

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;
