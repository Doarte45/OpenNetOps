export interface SidecarInfo {
  port: number;
  token: string;
}

export interface OpenedFile {
  path: string;
  contents: string;
}

export interface Api {
  getSidecar(): Promise<SidecarInfo>;
  getOpenRouterKey(): Promise<string>;
  openTopologyFile(): Promise<OpenedFile | null>;
  pickSaveTopologyPath(defaultPath?: string): Promise<string | null>;
  writeTopologyFile(path: string, contents: string): Promise<void>;
  pickCredPath(): Promise<string | null>;
}

declare global {
  interface Window {
    api: Api;
  }
}
