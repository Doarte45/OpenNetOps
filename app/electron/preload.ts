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
  getOpenRouterKey: (): Promise<string> => ipcRenderer.invoke("env:openrouterKey"),
  openTopologyFile: (): Promise<OpenedFile | null> => ipcRenderer.invoke("dialog:openTopology"),
  pickSaveTopologyPath: (defaultPath?: string): Promise<string | null> =>
    ipcRenderer.invoke("dialog:saveTopology", defaultPath),
  writeTopologyFile: (path: string, contents: string): Promise<void> =>
    ipcRenderer.invoke("fs:writeTopology", path, contents),
  pickCredPath: (): Promise<string | null> => ipcRenderer.invoke("dialog:credPath"),
};

contextBridge.exposeInMainWorld("api", api);

export type Api = typeof api;
