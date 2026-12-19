// The demo's canvas is view-only: pan, zoom, select and move, but nothing
// that changes the example's Devices, Links or configuration, since the
// Scenarios' recorded answers are for that network. Every structural action
// of the Topology store becomes a toast instead. The one write let through
// is the Operation runner's, which stores a commit's result on the Device
// (saveSimConfig, history-free): the fix Scenario's change.
import { useTopology } from "../src/editor/topologyStore";
import { notify } from "../src/ui/notify";

const MESSAGE =
  "Editing the Topology is in the desktop app. The demo keeps the example as it is, so the scripted agent's answers stay true.";

/** Actions that change what the network is, not where it's drawn. */
const STRUCTURAL = [
  "newProject",
  "replaceTopology",
  "addNodesAndLinks",
  "applyGns3Refresh",
  "patchLink",
  "addNode",
  "updateNode",
  "updateShape",
  "removeNode",
  "removeNodesAndLinks",
  "addShape",
  "addLink",
  "updateLink",
  "removeLink",
  "removeSelected",
  "cutSelection",
  "pasteClipboard",
  "duplicateSelection",
  "setName",
  "setLinkSource",
] as const;

export function lockEditing(): void {
  const state = useTopology.getState();
  const refuse = () => {
    notify(MESSAGE);
    return "";
  };
  const locked: Record<string, unknown> = Object.fromEntries(STRUCTURAL.map((name) => [name, refuse]));
  const { updateNetops, setToolMode } = state;
  locked.updateNetops = (...args: Parameters<typeof updateNetops>) =>
    args[2]?.recordHistory === false ? updateNetops(...args) : refuse();
  // Select and pan only: the other tools draw shapes, text or Links.
  locked.setToolMode = (mode: Parameters<typeof setToolMode>[0]) =>
    mode === "select" || mode === "pan" ? setToolMode(mode) : refuse();
  useTopology.setState(locked);
}
