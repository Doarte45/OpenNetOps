import type { CancellationToken, Logger, UpdateCheckResult } from "electron-updater";

/** What appUpdater.ts drives: electron-updater's AppUpdater subclasses, or
 *  PortableUpdater for the portable .exe. */
export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: Logger | null;
  on(event: "download-progress", listener: (info: { percent: number }) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  checkForUpdates(): Promise<UpdateCheckResult | null>;
  downloadUpdate(cancellationToken?: CancellationToken): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}
