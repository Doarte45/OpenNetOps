import { useTopology } from "./editor/topologyStore";
import { isTopologyDoc } from "./lib/topologyDoc";
import type { OpenedFile } from "./types/api";

/** Put a file main read on the canvas, then tell main to save there from now
 *  on. Throws, with the canvas and the save path unchanged, if it can't be
 *  loaded. */
export function loadOpenedFile(file: OpenedFile): void {
  const doc: unknown = JSON.parse(file.contents);
  if (!isTopologyDoc(doc)) throw new Error("the file has no topology in it");
  useTopology.getState().loadFromJSON(doc, file.path);
  window.api.topologyLoaded(file.openId);
}
