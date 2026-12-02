// Connects the Terminal dock to the rest of the app: the Topology's Devices,
// Simulated commits, the audit history, and ending sessions when another
// Topology is opened.
import { useCallback, useEffect, useMemo } from "react";
import { recordTerminalSession } from "./agent/operationHistoryStore";
import { saveSimConfig } from "./editor/simConfig";
import { useTopology } from "./editor/topologyStore";
import type { SidecarClient } from "./lib/sidecar";
import { useTerminalDock } from "./lib/terminalDock";
import { terminalDevices } from "./lib/terminalDevices";
import type { SessionEnd } from "./terminal/session";
import { TerminalDock } from "./terminal/TerminalDock";

export function AppTerminalDock({ sidecar }: { sidecar: SidecarClient | null }) {
  const nodes = useTopology((s) => s.nodes);
  const loadSeq = useTopology((s) => s.loadSeq);
  const filePath = useTopology((s) => s.filePath);
  const devices = useMemo(() => terminalDevices(nodes), [nodes]);

  // Sessions belong to the open Topology. The close runs first, so the
  // sessions are recorded under the old path before the new one is set.
  useEffect(() => () => useTerminalDock.getState().closeAll(), [loadSeq]);
  useEffect(() => useTerminalDock.getState().setTopologyPath(filePath), [filePath]);

  // Mod+J shows or hides the dock, as in VS Code.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onSessionEnd = useCallback((end: SessionEnd) => {
    recordTerminalSession({ ...end, topologyPath: end.topologyPath ?? null });
  }, []);

  return <TerminalDock sidecar={sidecar} devices={devices} saveSimConfig={saveSimConfig} onSessionEnd={onSessionEnd} />;
}

/** Show or hide the dock (View menu, command palette). */
export const toggleTerminal = () => useTerminalDock.getState().toggle();
