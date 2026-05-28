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
  openTopologyFile(): Promise<OpenedFile | null>;
  saveTopology(doc: unknown, defaultName?: string): Promise<string | null>;
  saveTopologyAs(doc: unknown, defaultName?: string): Promise<string | null>;
  resetTopologyPath(): void;
  pickCredPath(): Promise<string | null>;
}

declare global {
  interface Window {
    api: Api;
  }
}
