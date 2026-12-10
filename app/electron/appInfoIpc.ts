// App info for Settings → About and the Help menu: the version, and opening
// the logs and data folders in the system file manager.

import { app, shell, type IpcMain } from "electron";

async function openFolder(dir: string, what: string): Promise<void> {
  const error = await shell.openPath(dir);
  if (error) console.error(`[main] failed to open ${what} folder: ${error}`);
}

export function registerAppInfoIpc(ipcMain: IpcMain, logsDir: string): void {
  const dataDir = app.getPath("userData");
  ipcMain.handle("app:info", () => ({ version: app.getVersion(), logsDir, dataDir }));
  ipcMain.handle("app:openLogs", () => openFolder(logsDir, "logs"));
  ipcMain.handle("app:openData", () => openFolder(dataDir, "data"));
}
