// Connects the Terminal dock to the rest of the app: the Topology's Devices,
// Simulated commits, the audit history, and ending sessions when another
// Topology is opened.
import { useCallback, useEffect, useMemo } from "react";
import { recordTerminalSession } from "./agent/operationHistoryStore";
import { saveSimConfig } from "./editor/simConfig";
import { useTopology } from "./editor/topologyStore";
import { useGns3 } from "./gns3/gns3Store";
import { SidecarError, type SidecarClient } from "./lib/sidecar";
import { useTerminalDock } from "./lib/terminalDock";
import { terminalDevices } from "./lib/terminalDevices";
import type { TypedLogin } from "./terminal/liveSession";
import type { SessionEnd } from "./terminal/session";
import { TerminalDock } from "./terminal/TerminalDock";
import { notify, notifyError } from "./ui/notify";

interface Props {
  sidecar: SidecarClient | null;
  /** Unlock the Vault; resolves true once it is open. */
  requestUnlock(context?: string): Promise<boolean>;
  /** The Vault's credential names changed. */
  onCredentialsChanged(refs: string[]): void;
}

export function AppTerminalDock({ sidecar, requestUnlock, onCredentialsChanged }: Props) {
  const nodes = useTopology((s) => s.nodes);
  const loadSeq = useTopology((s) => s.loadSeq);
  const filePath = useTopology((s) => s.filePath);
  const gns3Live = useGns3((s) => s.live);
  const gns3Status = useGns3((s) => s.status);
  const gns3Busy = useGns3((s) => s.busy);
  const devices = useMemo(
    () => terminalDevices(nodes, { live: gns3Live, status: gns3Status, busy: gns3Busy }),
    [nodes, gns3Live, gns3Status, gns3Busy],
  );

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

  // A login typed in the dock worked and the user asked to keep it: store it
  // in the Vault (unlocking it first if needed) and assign it to the Device.
  const saveLogin = useCallback(
    async (device: string, login: TypedLogin & { saveAs: string }) => {
      if (!sidecar) return;
      const unlocked = await requestUnlock(`Unlock the Vault to save the login for ${device} as "${login.saveAs}".`);
      if (!unlocked) {
        notify(`The login for ${device} was not saved: the Vault stayed locked.`);
        return;
      }
      try {
        const res = await sidecar.createCred(login.saveAs, login.username, login.password);
        onCredentialsChanged(res.refs.map((r) => r.ref));
      } catch (e) {
        notifyError(`Couldn't save "${login.saveAs}" to the Vault: ${e instanceof SidecarError ? e.detail : String(e)}`);
        return;
      }
      const topo = useTopology.getState();
      const node = topo.nodes.find((n) => n.name === device);
      if (node?.netops) topo.updateNetops(node.id, { credential_ref: login.saveAs });
      notify(`Saved "${login.saveAs}" to the Vault and assigned it to ${device}.`);
    },
    [sidecar, requestUnlock, onCredentialsChanged],
  );

  return (
    <TerminalDock
      sidecar={sidecar}
      devices={devices}
      saveSimConfig={saveSimConfig}
      onSessionEnd={onSessionEnd}
      requestUnlock={requestUnlock}
      saveLogin={(device, login) => void saveLogin(device, login)}
      startGns3Node={(id) => void useGns3.getState().act("start", [id])}
    />
  );
}

/** Show or hide the dock (View menu, command palette). */
export const toggleTerminal = () => useTerminalDock.getState().toggle();
