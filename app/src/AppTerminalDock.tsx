// Connects the Terminal dock to the rest of the app: the Topology's Devices,
// Simulated commits, the audit history, and ending sessions when another
// Topology is opened.
import { lazy, memo, Suspense, useCallback, useEffect, useMemo } from "react";
import { recordTerminalSession } from "./agent/operationHistoryStore";
import { saveSimConfig } from "./editor/simConfig";
import { useTopology } from "./editor/topologyStore";
import { useGns3 } from "./gns3/gns3Store";
import { SidecarError, type SidecarClient } from "./lib/sidecar";
import { useTerminalDock, type TerminalTab } from "./lib/terminalDock";
import { terminalDevices } from "./lib/terminalDevices";
import type { TypedLogin } from "./terminal/liveSession";
import type { SessionEnd } from "./terminal/session";
import { notify, notifyError } from "./ui/notify";

// Lazy-load TerminalDock (and xterm.js + xterm.css) only once the dock is opened.
const TerminalDock = lazy(() => import("./terminal/TerminalDock").then((m) => ({ default: m.TerminalDock })));

interface Props {
  sidecar: SidecarClient | null;
  /** Unlock the Vault; resolves true once it is open. */
  requestUnlock(context?: string): Promise<boolean>;
  /** The Vault's credential names changed. */
  onCredentialsChanged(refs: string[]): void;
}

export const AppTerminalDock = memo(function AppTerminalDock({
  sidecar,
  requestUnlock,
  onCredentialsChanged,
}: Props) {
  const dockMounted = useTerminalDock((s) => s.open || s.tabs.length > 0);
  const loadSeq = useTopology((s) => s.loadSeq);
  const filePath = useTopology((s) => s.filePath);

  // Sessions belong to the open Topology. The close runs first, so the
  // sessions are recorded under the old Topology before the new one is set.
  useEffect(() => () => useTerminalDock.getState().closeAll(), [loadSeq]);
  useEffect(() => useTerminalDock.getState().setTopology(filePath, loadSeq), [filePath, loadSeq]);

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

  if (!dockMounted) return null;
  return (
    <Suspense fallback={null}>
      <MountedTerminalDock
        sidecar={sidecar}
        requestUnlock={requestUnlock}
        onCredentialsChanged={onCredentialsChanged}
      />
    </Suspense>
  );
});

function MountedTerminalDock({ sidecar, requestUnlock, onCredentialsChanged }: Props) {
  const structureVersion = useTopology((s) => s.structureVersion);
  const gns3Live = useGns3((s) => s.live);
  const gns3Status = useGns3((s) => s.status);
  const gns3Busy = useGns3((s) => s.busy);
  const devices = useMemo(() => {
    void structureVersion;
    return terminalDevices(useTopology.getState().nodes, { live: gns3Live, status: gns3Status, busy: gns3Busy });
  }, [structureVersion, gns3Live, gns3Status, gns3Busy]);

  const onSessionEnd = useCallback((end: SessionEnd, tab: TerminalTab) => {
    recordTerminalSession({ ...end, topologyPath: tab.topologyPath, loadSeq: tab.loadSeq });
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

  const handleSaveLogin = useCallback(
    (device: string, login: TypedLogin & { saveAs: string }) => {
      void saveLogin(device, login);
    },
    [saveLogin],
  );

  const startGns3Node = useCallback((id: string) => {
    void useGns3.getState().act("start", [id]);
  }, []);

  return (
    <TerminalDock
      sidecar={sidecar}
      devices={devices}
      saveSimConfig={saveSimConfig}
      onSessionEnd={onSessionEnd}
      requestUnlock={requestUnlock}
      saveLogin={handleSaveLogin}
      startGns3Node={startGns3Node}
    />
  );
}

/** Show or hide the dock (View menu, command palette). */
export const toggleTerminal = () => useTerminalDock.getState().toggle();
