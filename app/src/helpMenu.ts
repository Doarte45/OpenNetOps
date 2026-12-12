// The title bar's Help menu.
import type { MenuItem } from "./editor/MenuButton";
import { MOD } from "./editor/shortcuts";
import { updateCommands } from "./updates/updateCommands";
import { has } from "./lib/features";

export function helpMenuItems(open: { shortcuts(): void; palette(): void }): MenuItem[] {
  return [
    { label: "Keyboard shortcuts", shortcut: "?", run: open.shortcuts },
    { label: "Command palette", shortcut: `${MOD}+K`, run: open.palette },
    // None in dev runs or with updates turned off.
    ...updateCommands().map((c, i) => ({ label: c.title, disabled: c.disabled, separator: i === 0, run: c.run })),
    ...(has("files") ? [{ label: "Open logs folder", separator: true, run: () => void window.api.openLogsFolder() }] : []),
  ];
}
