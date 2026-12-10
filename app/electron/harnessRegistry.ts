// The main half of the harness registry: each CLI harness's backend (its
// IPC, sessions, model catalog and settings defaults), keyed by harness name.
// The renderer's half is src/agent/harnessRegistry.ts. pi/OpenRouter, the
// original harness, runs in the renderer; main only serves its catalog.
//
// Each thread is bound to one harness when it's created
// (ChatSessionRecord.harness).

import type { IpcMain } from "electron";
import { isCliHarness, type CliHarness } from "../src/types/harness";
import { antigravityHarness } from "./antigravityHarness";
import { claudeHarness } from "./claudeHarness";
import type { CatalogSnapshot, CliHarnessBackend } from "./cliHarnessIpc";
import { codexHarness } from "./codexHarness";
import { harnessAuth } from "./harnessAuth";
import { harnessArg, registerHarnessSettingsIpc } from "./harnessSettings";

export const CLI_HARNESS_BACKENDS: Record<CliHarness, CliHarnessBackend> = {
  claude: claudeHarness,
  codex: codexHarness,
  antigravity: antigravityHarness,
};

/** Settings, default-harness, catalog, login check and every CLI harness's IPC.
 *  `piCatalog` serves the OpenRouter catalog that main.ts owns. */
export function registerHarnessIpc(
  ipcMain: IpcMain,
  userDataDir: string,
  piCatalog: (force: boolean) => Promise<CatalogSnapshot>,
): void {
  registerHarnessSettingsIpc(ipcMain, userDataDir, (h) =>
    h === "pi" ? undefined : CLI_HARNESS_BACKENDS[h].settingsDefaults,
  );

  ipcMain.handle("models:catalog", async (_e, force: unknown, harness: unknown) => {
    const h = harnessArg(harness);
    return h === "pi" ? piCatalog(force === true) : CLI_HARNESS_BACKENDS[h].catalog(force === true);
  });

  ipcMain.handle("harness:auth", (_e, harness: unknown) => {
    if (!isCliHarness(harness)) throw new Error(`not a CLI harness: ${String(harness)}`);
    return harnessAuth(harness);
  });

  for (const backend of Object.values(CLI_HARNESS_BACKENDS)) backend.register();
}

export function stopAllHarnessSessions(): void {
  for (const backend of Object.values(CLI_HARNESS_BACKENDS)) backend.stopAll();
}
