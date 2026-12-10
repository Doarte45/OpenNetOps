// Whether each harness can run a thread, as far as the app knows without
// asking anyone to sign in: a CLI harness whose install was found, or
// OpenRouter with an API key. (Login is checked on demand, in Settings.)

import { useCliStatus } from "../agent/cliStatusStore";
import { useHarnessErrors } from "../agent/harnessErrorStore";
import { useModels } from "../agent/modelStore";
import { AGENT_HARNESSES, CLI_HARNESSES, type AgentHarness } from "../types/harness";

/** Per harness: true or false, or null while it isn't known yet. */
export type Readiness = Record<AgentHarness, boolean | null>;

export function useReadiness(): Readiness {
  const status = useCliStatus((s) => s.status);
  const piReady = useModels((s) => (s.hydrated ? s.hasApiKey : null));
  const cli = Object.fromEntries(
    CLI_HARNESSES.map((h) => [h, status[h] === null ? null : status[h].state === "ok"]),
  ) as Record<(typeof CLI_HARNESSES)[number], boolean | null>;
  return { ...cli, pi: piReady };
}

/** No harness can run a thread (false while that isn't known yet). */
export function noneReady(r: Readiness): boolean {
  return AGENT_HARNESSES.every((h) => r[h] === false);
}

/** Whether the Settings gear should carry a dot: no harness can run, or a
 *  harness failed since Settings was last open. */
export function useSettingsAttention(): boolean {
  const readiness = useReadiness();
  const unseen = useHarnessErrors((s) => Object.values(s.last).some((e) => !e.seen));
  return unseen || noneReady(readiness);
}
