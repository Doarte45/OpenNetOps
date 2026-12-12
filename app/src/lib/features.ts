// Features a build of the renderer may lack. The desktop app has them all;
// the site's web demo (app/demo/) lists what it can't offer in
// `window.api.unavailable`. Plumbing a visitor wouldn't miss is hidden; what
// shows what OpenNetOps can do stays visible, disabled, with DESKTOP_ONLY as
// its tooltip.
import type { AppFeature } from "../types/api";

export type { AppFeature };

/** The tooltip on a feature the demo shows but can't run. */
export const DESKTOP_ONLY = "In the desktop app";

export function has(feature: AppFeature): boolean {
  return !(typeof window !== "undefined" && window.api?.unavailable?.includes(feature));
}

/** The feature each command needs, by id prefix or exact id. */
const COMMAND_FEATURES: Array<[RegExp, AppFeature]> = [
  [/^file\.(new|open|save|saveAs)$/, "files"],
  [/^(file\.(openGns3|refreshGns3)|gns3\.)/, "gns3"],
  [/^(edit\.|tool\.(rect|circle|text|link)$|canvas\.relayout$)/, "editing"],
  [/^creds\./, "vault"],
  [/^view\.terminal$/, "terminal"],
  [/^app\.settings$/, "settings"],
  [/^help\.logs$/, "files"],
  [/^help\.(checkUpdates|autoUpdates)$/, "updates"],
];

/** Drop the commands this build can't run (menus and the command palette). */
export function availableCommands<C extends { id: string }>(commands: C[]): C[] {
  return commands.filter((c) => COMMAND_FEATURES.every(([re, f]) => !re.test(c.id) || has(f)));
}
