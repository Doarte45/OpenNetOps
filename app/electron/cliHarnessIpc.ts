// The main half every CLI harness shares: its "<harness>:<name>" IPC
// channels (preload's cliHarnessApi), the thread → session map they route
// through, and the Locate…/auto-detect handling of its executable. Each
// *Harness.ts supplies its session class and the rest of a CliHarnessSpec.

import { BrowserWindow, dialog, ipcMain, type OpenDialogOptions, type WebContents } from "electron";
import type {
  CatalogModel,
  CliCompleteRequest,
  CliCompletion,
  CliSessionConfig,
  CliStartRequest,
  CliStatus,
  CliToolResult,
} from "../src/types/api";
import type { CliHarness } from "../src/types/harness";
import type { CliLocator } from "./cliLocator";
import type { SettingsDefaults } from "./modelSettings";

/** One thread's conversation with a CLI. */
export interface CliSession {
  /** Load the thread's conversation, so the renderer knows before the first
   *  message whether the CLI still has it (`resumed`). */
  start(): Promise<{ resumed: boolean }>;
  /** Takes the rest of `<harness>:send`'s arguments (Api types them). */
  send(...args: never[]): Promise<void>;
  /** Have the CLI compact the conversation's context, if it can be asked. */
  compact?(): Promise<void>;
  interrupt(): Promise<void>;
  configure(config: CliSessionConfig): void;
  resolveTool(callId: string, result: CliToolResult): void;
  /** Stop for good (thread closed or replaced, app quitting). */
  close(): void;
}

export interface CatalogSnapshot {
  fetchedAt: number;
  models: CatalogModel[];
}

export interface CliHarnessSpec<S extends CliSession> {
  harness: CliHarness;
  /** As in "no <name> thread <key>". */
  name: string;
  cli: CliLocator;
  /** The Locate… dialog: its title, and the file types offered on Windows. */
  locate: { title: string; windowsFilter: { name: string; extensions: string[] } };
  /** Models the user's login can use. */
  catalog(force: boolean): Promise<CatalogSnapshot>;
  /** Model settings for a fresh install (modelSettings.ts). */
  settingsDefaults: SettingsDefaults;
  /** The session for a new thread; started right after it's stored. */
  createSession(req: CliStartRequest, sender: WebContents): Promise<S>;
  complete(req: CliCompleteRequest): Promise<CliCompletion | null>;
  /** A different executable was picked (or auto-detect chosen): drop what
   *  came from the old one, such as a cached catalog or a running process. */
  onCliChanged(): void;
  /** App quitting: runs after every session is closed. */
  onStopAll?(): void;
}

/** A CLI harness as the harness registry sees it. */
export interface CliHarnessBackend {
  harness: CliHarness;
  catalog(force: boolean): Promise<CatalogSnapshot>;
  settingsDefaults: SettingsDefaults;
  /** Serve the harness's IPC channels. */
  register(): void;
  /** Close every session (app quitting). */
  stopAll(): void;
}

export function cliHarnessIpc<S extends CliSession>(
  spec: CliHarnessSpec<S>,
): CliHarnessBackend & { sessions: Map<string, S> } {
  const sessions = new Map<string, S>();
  /** Starts still waiting on createSession, by thread key. */
  const starting = new Map<string, symbol>();
  const h = spec.harness;

  function session(key: string): S {
    const s = sessions.get(key);
    if (!s) throw new Error(`no ${spec.name} thread ${key}`);
    return s;
  }

  async function cliChanged(): Promise<CliStatus> {
    spec.onCliChanged();
    return spec.cli.status(true);
  }

  function register(): void {
    ipcMain.handle(`${h}:start`, async (e, req: CliStartRequest): Promise<{ resumed: boolean }> => {
      // createSession can take a while (it may spawn a CLI). A later start
      // or close for the same thread replaces this one's token meanwhile;
      // then this session is already stale and must not be stored, or its
      // process would outlive the thread.
      const token = Symbol(req.key);
      starting.set(req.key, token);
      sessions.get(req.key)?.close();
      sessions.delete(req.key);
      let s: S;
      try {
        s = await spec.createSession(req, e.sender);
      } catch (err) {
        if (starting.get(req.key) === token) starting.delete(req.key);
        throw err;
      }
      if (starting.get(req.key) !== token) {
        s.close();
        throw new Error(`${spec.name} thread ${req.key} was restarted or closed while it was starting`);
      }
      starting.delete(req.key);
      sessions.set(req.key, s);
      return s.start();
    });

    ipcMain.handle(`${h}:send`, async (_e, key: string, ...args: unknown[]) => {
      await session(key).send(...(args as never[]));
    });

    ipcMain.handle(`${h}:compact`, async (_e, key: string) => {
      const s = session(key);
      if (!s.compact) throw new Error(`${spec.name} threads can't be compacted on request`);
      await s.compact();
    });

    ipcMain.handle(`${h}:cliStatus`, (_e, force: unknown) => spec.cli.status(force === true));

    /** Forget a picked executable and go back to auto-detection. A specific
     *  path can only come from main's own file dialog (pickCliPath): main
     *  runs whatever is stored, so the renderer must not be able to name an
     *  arbitrary file. */
    ipcMain.handle(`${h}:useAutoDetect`, async (): Promise<CliStatus> => {
      await spec.cli.writeConfiguredPath(null);
      return cliChanged();
    });

    ipcMain.handle(`${h}:pickCliPath`, async (e): Promise<CliStatus | null> => {
      const win = BrowserWindow.fromWebContents(e.sender);
      const opts: OpenDialogOptions = {
        title: spec.locate.title,
        properties: ["openFile"],
        filters: process.platform === "win32" ? [spec.locate.windowsFilter] : [{ name: "All files", extensions: ["*"] }],
      };
      const result = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (result.canceled || !result.filePaths[0]) return null;
      await spec.cli.writeConfiguredPath(spec.cli.pathToStore(result.filePaths[0]));
      return cliChanged();
    });

    ipcMain.handle(`${h}:interrupt`, async (_e, key: string) => {
      await sessions.get(key)?.interrupt();
    });

    ipcMain.handle(`${h}:configure`, (_e, key: string, config: CliSessionConfig) => {
      sessions.get(key)?.configure(config);
    });

    ipcMain.handle(`${h}:close`, (_e, key: string) => {
      starting.delete(key);
      sessions.get(key)?.close();
      sessions.delete(key);
    });

    ipcMain.handle(`${h}:toolResult`, (_e, key: string, callId: string, result: CliToolResult) => {
      sessions.get(key)?.resolveTool(callId, result);
    });

    ipcMain.handle(`${h}:complete`, (_e, req: CliCompleteRequest) => spec.complete(req));
  }

  return {
    harness: h,
    sessions,
    catalog: (force) => spec.catalog(force),
    settingsDefaults: spec.settingsDefaults,
    register,
    stopAll() {
      starting.clear();
      for (const s of sessions.values()) s.close();
      sessions.clear();
      spec.onStopAll?.();
    },
  };
}
