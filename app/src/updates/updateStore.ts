// The renderer's view of app updates (electron/appUpdater.ts): main's
// settings and status, plus the user's actions on them. Shared by the update
// notice, the Help overlay and the command palette.
import { create } from "zustand";
import type { AppUpdateSettings, AppUpdateStatus } from "../types/api";
import { notify, notifyError } from "../ui/notify";

interface UpdateState {
  settings: AppUpdateSettings;
  status: AppUpdateStatus;
  /** The version whose notice the user closed; shown again next launch. */
  dismissed: string | null;
  checking: boolean;
}

export const useUpdates = create<UpdateState>(() => ({
  settings: { enabled: false, auto: true, format: null },
  status: { state: "none" },
  dismissed: null,
  checking: false,
}));

let started = false;

/** Load settings and status from main and follow status changes. Runs once;
 *  a no-op without the preload (tests). */
export function initUpdates(): void {
  const api = window.api?.update;
  if (started || !api) return;
  started = true;
  const setStatus = (status: AppUpdateStatus) => useUpdates.setState({ status });
  api.settings().then((settings) => useUpdates.setState({ settings }), () => {});
  api.status().then(setStatus, () => {});
  api.onStatus(setStatus);
}

/** "Check for updates": says what it found, unlike the background checks. */
export async function checkForUpdatesNow(): Promise<void> {
  useUpdates.setState({ checking: true, dismissed: null });
  try {
    const result = await window.api.update.check();
    if (result.outcome === "current") notify("OpenNetOps is up to date.");
    else if (result.outcome === "error") notifyError(`Couldn't check for updates: ${result.message}`);
    // "available": the update notice shows it.
  } finally {
    useUpdates.setState({ checking: false });
  }
}

export async function setAutoCheck(auto: boolean): Promise<void> {
  await window.api.update.setAuto(auto);
  useUpdates.setState((s) => ({ settings: { ...s.settings, auto } }));
}

export function dismissUpdate(version: string): void {
  useUpdates.setState({ dismissed: version });
}
