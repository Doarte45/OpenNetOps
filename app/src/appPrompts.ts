// Questions and messages App.tsx shows before switching files or threads.
import { confirmDialog } from "./ui/notify";

export const AGENT_BUSY_MESSAGE = "The agent is busy in this thread. Wait for it to finish (or stop it) first.";

/** Ask before abandoning a live agent run; resolves true to go ahead. */
export function confirmStopRun(busy: boolean): Promise<boolean> {
  if (!busy) return Promise.resolve(true);
  return confirmDialog({
    title: "Stop the agent?",
    message: "The agent is still running in this thread. Stop it and continue?",
    confirmLabel: "Stop and continue",
    danger: true,
  });
}

/** Ask before throwing away unsaved topology changes; resolves true to go ahead. */
export function confirmDiscard(dirty: boolean, title = "Discard unsaved changes?"): Promise<boolean> {
  if (!dirty) return Promise.resolve(true);
  return confirmDialog({
    title,
    message: "Your changes to this topology haven't been saved.",
    confirmLabel: "Discard",
    danger: true,
  });
}
