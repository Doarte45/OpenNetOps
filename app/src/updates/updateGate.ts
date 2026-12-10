// What has to settle before the app restarts into an update. A running
// Operation or agent turn blocks it: a restart would cut off a config push
// half-way. Open Terminal sessions only need the user's say-so. Unsaved
// Topology changes are asked about by main, as when closing the window.
import { useRuntimeStatus } from "../agent/runtimeStatusStore";
import { useThreadActivity } from "../agent/threads";
import { useTerminalDock } from "../lib/terminalDock";
import { confirmDialog } from "../ui/notify";

function blocker(agentLive: boolean, operationRunning: boolean): string | null {
  if (operationRunning) return "Wait for the running operation to finish first.";
  if (agentLive) return "Wait for the agent to finish (or stop it) first.";
  return null;
}

const anyRunning = (byName: Record<string, string>) => Object.values(byName).includes("running");

/** Why the restart has to wait, or null; re-renders as that changes. */
export function useUpdateBlocker(): string | null {
  const agentLive = useThreadActivity((s) => s.live !== null);
  const operationRunning = useRuntimeStatus((s) => anyRunning(s.byName));
  return blocker(agentLive, operationRunning);
}

export function updateBlocker(): string | null {
  return blocker(useThreadActivity.getState().live !== null, anyRunning(useRuntimeStatus.getState().byName));
}

/** Restart into the downloaded update unless something blocks it or the user
 *  declines. True if the app is restarting. */
export async function restartToUpdate(): Promise<boolean> {
  if (updateBlocker()) return false;
  const sessions = useTerminalDock.getState().tabs.length;
  if (sessions > 0) {
    const ok = await confirmDialog({
      title: "Restart to update?",
      message: `${sessions === 1 ? "A terminal session" : `${sessions} terminal sessions`} will be disconnected.`,
      confirmLabel: "Restart",
    });
    if (!ok || updateBlocker()) return false;
  }
  return window.api.update.install();
}
