// App updates from GitHub Releases. The app checks at startup and every few
// hours (unless the user turned that off); when there's a newer version the
// renderer offers it, and nothing downloads until the user asks. Once
// downloaded, the renderer checks nothing is running and asks main to quit and
// install, which relaunches the new version.
//
// Feed: electron-builder writes resources/app-update.yml from `publish` in
// electron-builder.yml, and release.yml attaches latest.yml (Windows),
// latest-linux.yml and latest-portable.yml to every release. electron-updater
// picks the release: a stable build only sees stable releases; an alpha/beta
// build sees the newest alpha, beta or stable one. Drafts are never offered.
//
// Per install format:
//  - nsis: reruns the new installer silently.
//  - appimage: replaces the AppImage file.
//  - deb: `dpkg -i` through pkexec, which asks for the user's password. It
//    runs synchronously, so the window is frozen until the prompt is answered.
//  - portable: see portableUpdater.ts.
// Nothing installs on a normal quit. Dev runs, macOS and
// OPENNETOPS_DISABLE_UPDATES=1 turn the whole feature off.

import { app, net, shell, type IpcMain } from "electron";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppImageUpdater, CancellationToken, DebUpdater, NsisUpdater } from "electron-updater";
import type { AppUpdateSettings, AppUpdateStatus, InstallFormat, UpdateCheckOutcome } from "../src/types/api";
import { JsonStore } from "./jsonStore";
import { PortableUpdater } from "./portableUpdater";
import type { Updater } from "./updaterTypes";

export const RELEASES_URL = "https://github.com/Doarte45/OpenNetOps/releases";
const FIRST_CHECK_MS = 10_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
/** Lets the renderer paint "installing" (the .deb password hint) before a
 *  synchronous install freezes main. */
const INSTALL_DELAY_MS = 300;
/** How long after starting the install the app should have begun to quit. */
const INSTALL_TIMEOUT_MS = 15_000;

/** How this copy of the app was installed, or null if it can't be updated. */
export function installFormat(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): InstallFormat | null {
  if (env.OPENNETOPS_DISABLE_UPDATES === "1") return null;
  if (platform === "win32") return env.PORTABLE_EXECUTABLE_FILE ? "portable" : "nsis";
  if (platform === "linux") return env.APPIMAGE ? "appimage" : "deb";
  return null;
}

const firstLine = (m: unknown) => String(m instanceof Error ? m.message : m).split("\n", 1)[0];

/** A download or install failure, short enough for the update notice; the
 *  full message is in the log. */
export function failureMessage(e: unknown): string {
  const line = firstLine(e);
  if (/sha512 (checksum )?mismatch/i.test(line)) return "the download didn't match the release's checksum.";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

/** The part of a cancellation token the controller uses. */
export interface CancelToken {
  readonly cancelled: boolean;
  cancel(): void;
}

export interface UpdateController {
  status(): AppUpdateStatus;
  /** Ask GitHub whether there is a newer version. */
  check(): Promise<UpdateCheckOutcome>;
  download(): Promise<void>;
  cancelDownload(): void;
  /** Quit and install the downloaded update, if `confirmQuit` allows
   *  (unsaved changes). False when nothing was started. */
  install(confirmQuit: () => boolean): boolean;
  /** The release page of the version on offer, if any. */
  releaseUrl(): string | null;
  /** The app has started quitting (before-quit): an install under way is
   *  going ahead, however long the shutdown takes. */
  quitting(): void;
}

export function createUpdateController(
  updater: Updater,
  publish: (status: AppUpdateStatus) => void,
  opts: { newToken(): CancelToken; installDelayMs?: number; installTimeoutMs?: number },
): UpdateController {
  let status: AppUpdateStatus = { state: "none" };
  let token: CancelToken | null = null;
  let installWatchdog: ReturnType<typeof setTimeout> | null = null;
  const set = (next: AppUpdateStatus) => {
    status = next;
    publish(next);
  };
  const version = () => (status.state === "none" ? null : status.version);

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  // Into the app log, one line each: a failed check (offline, rate-limited)
  // otherwise dumps a stack and the response headers.
  updater.logger = {
    info: (m) => console.log(`[updater] ${firstLine(m)}`),
    warn: (m) => console.warn(`[updater] ${firstLine(m)}`),
    error: (m) => console.error(`[updater] ${firstLine(m)}`),
  };
  updater.on("download-progress", (p) => {
    if (status.state === "downloading") set({ ...status, percent: Math.floor(p.percent) });
  });
  // A failed check or download also rejects its promise; only an install
  // failure (the .deb's dpkg, a missing installer) arrives this way alone.
  updater.on("error", (e) => {
    if (status.state === "installing") set({ state: "failed", version: status.version, message: failureMessage(e) });
  });

  return {
    status: () => status,
    async check() {
      // Mid-download or later, the answer is already known.
      if (status.state === "downloading" || status.state === "ready" || status.state === "installing") {
        return { outcome: "available", version: status.version };
      }
      try {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) return { outcome: "current" };
        const latest = result.updateInfo.version;
        if (status.state !== "failed" || status.version !== latest) set({ state: "available", version: latest });
        return { outcome: "available", version: latest };
      } catch (e) {
        return { outcome: "error", message: firstLine(e) };
      }
    },
    async download() {
      if (status.state !== "available" && status.state !== "failed") return;
      const v = status.version;
      const t = (token = opts.newToken());
      set({ state: "downloading", version: v, percent: 0 });
      try {
        await updater.downloadUpdate(t as CancellationToken);
        set({ state: "ready", version: v });
      } catch (e) {
        if (!t.cancelled) console.error(`[updater] download failed: ${firstLine(e)}`);
        set(t.cancelled ? { state: "available", version: v } : { state: "failed", version: v, message: failureMessage(e) });
      } finally {
        if (token === t) token = null;
      }
    },
    cancelDownload() {
      token?.cancel();
    },
    install(confirmQuit) {
      if (status.state !== "ready" || !confirmQuit()) return false;
      const v = status.version;
      set({ state: "installing", version: v });
      const fail = (message: string) => {
        if (status.state === "installing") set({ state: "failed", version: v, message });
      };
      setTimeout(() => {
        try {
          // Silent: the NSIS installer reuses the install folder without its
          // wizard. Then start the updated app.
          updater.quitAndInstall(true, true);
        } catch (e) {
          fail(failureMessage(e));
          return;
        }
        // Never started quitting: the install didn't start (and said
        // nothing), so don't leave the notice on "Installing…" forever.
        // quitting() cancels this, so a slow shutdown doesn't count.
        installWatchdog = setTimeout(() => fail("the installer didn't start."), opts.installTimeoutMs ?? INSTALL_TIMEOUT_MS);
      }, opts.installDelayMs ?? INSTALL_DELAY_MS);
      return true;
    },
    quitting() {
      if (installWatchdog) clearTimeout(installWatchdog);
      installWatchdog = null;
    },
    releaseUrl() {
      const v = version();
      return v ? `${RELEASES_URL}/tag/v${v}` : null;
    },
  };
}

function newUpdater(format: InstallFormat): Updater {
  switch (format) {
    case "nsis":
      return new NsisUpdater();
    case "appimage":
      return new AppImageUpdater();
    case "deb":
      return new DebUpdater();
    case "portable":
      return new PortableUpdater(new NsisUpdater(), {
        exePath: process.env.PORTABLE_EXECUTABLE_FILE ?? "",
        assetsUrl: (version) => `${RELEASES_URL}/download/v${version}`,
        fetch: (url) => net.fetch(url),
        tempDir: tmpdir(),
        runDetached: (command, args) =>
          spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true })
            // Without a listener a failed spawn is an uncaught exception in main.
            .on("error", (e) => console.error(`[updater] could not start ${command}: ${e.message}`))
            .unref(),
        quit: () => app.quit(),
      });
  }
}

/** Serve update:* IPC and, in a packaged app, check now and then. */
export function registerAppUpdater(opts: {
  ipcMain: IpcMain;
  userDataDir: string;
  broadcast: (channel: string, ...args: unknown[]) => void;
  /** False if the user keeps unsaved changes instead of quitting. */
  confirmQuit: () => boolean;
}): void {
  const { ipcMain } = opts;
  const format = app.isPackaged ? installFormat(process.platform, process.env) : null;
  const store = new JsonStore<{ auto: boolean }>(join(opts.userDataDir, "updates.json"), {
    fallback: () => ({ auto: true }),
    parse: (raw) => ({ auto: (raw as { auto?: unknown } | null)?.auto !== false }),
  });
  let controller: UpdateController | null = null;

  ipcMain.handle("update:settings", async (): Promise<AppUpdateSettings> => ({
    enabled: format !== null,
    auto: (await store.read()).auto,
    format,
  }));
  ipcMain.handle("update:setAuto", async (_e, auto: unknown): Promise<void> => {
    if (typeof auto === "boolean") await store.update(() => ({ auto }));
  });
  ipcMain.handle("update:status", (): AppUpdateStatus => controller?.status() ?? { state: "none" });
  ipcMain.handle(
    "update:check",
    async (): Promise<UpdateCheckOutcome> =>
      controller ? controller.check() : { outcome: "error", message: "Updates are turned off in this build." },
  );
  ipcMain.handle("update:download", async (): Promise<void> => controller?.download());
  ipcMain.handle("update:cancelDownload", (): void => controller?.cancelDownload());
  ipcMain.handle("update:install", (): boolean => controller?.install(opts.confirmQuit) ?? false);
  ipcMain.handle("update:openRelease", async (): Promise<void> => {
    const url = controller?.releaseUrl() ?? RELEASES_URL;
    await shell.openExternal(url);
  });

  if (!format) return;
  void app.whenReady().then(() => {
    const c = createUpdateController(newUpdater(format), (s) => opts.broadcast("update:status", s), {
      newToken: () => new CancellationToken(),
    });
    controller = c;
    app.on("before-quit", () => c.quitting());
    const background = async () => {
      if (!(await store.read()).auto) return;
      const result = await c.check();
      if (result.outcome === "error") console.error(`[updater] check failed: ${result.message}`);
    };
    setTimeout(() => void background(), FIRST_CHECK_MS);
    setInterval(() => void background(), CHECK_EVERY_MS);
  });
}
