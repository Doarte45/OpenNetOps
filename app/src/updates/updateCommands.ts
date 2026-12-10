import type { Command } from "../editor/CommandPalette";
import { checkForUpdatesNow, setAutoCheck, useUpdates } from "./updateStore";

/** Command palette entries for app updates; none when updates are off. */
export function updateCommands(): Command[] {
  const { settings, checking } = useUpdates.getState();
  if (!settings.enabled) return [];
  return [
    { id: "help.checkUpdates", group: "Help", title: "Check for updates", disabled: checking, run: () => void checkForUpdatesNow() },
    {
      id: "help.autoUpdates",
      group: "Help",
      title: settings.auto ? "Turn off automatic update checks" : "Turn on automatic update checks",
      run: () => void setAutoCheck(!settings.auto),
    },
  ];
}
