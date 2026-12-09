import { useEffect } from "react";
import { harnessOfAgent, isCliAgent, type ChatAgent } from "./agent";
import { useModels } from "./modelStore";
import { buildModel, type ModelOption, type ThinkingLevel } from "./models";
import type { AgentHarness, CatalogModel } from "../types/api";

/** Keep the model store on the active thread's harness (each harness keeps
 *  its own model settings), and apply model + reasoning changes to the live
 *  agent in place.
 *
 *  AgentState.model and .thinkingLevel are mutable and consulted for the next
 *  turn, so swapping them mid-conversation just changes what subsequent
 *  prompts use — analogous to seeding agent.state.messages by assignment. A
 *  CLI harness's agent takes them through configure(). */
export function useAgentModelSync(opts: {
  agent: ChatAgent | null;
  chatBaseUrl: string | null;
  activeHarness: AgentHarness;
  selectedModel: ModelOption;
  selectedInfo: CatalogModel | null;
  effectiveLevel: ThinkingLevel;
}): void {
  const { agent, chatBaseUrl, activeHarness, selectedModel, selectedInfo, effectiveLevel } = opts;
  // The harness whose model settings are loaded (lags during a switch).
  const modelsHarness = useModels((s) => s.settingsFor);
  useEffect(() => {
    void useModels.getState().setHarness(activeHarness);
  }, [activeHarness]);

  useEffect(() => {
    if (!agent || chatBaseUrl === null) return;
    // Right after a switch between threads on different harnesses, the
    // store still holds the other harness's model until it re-hydrates.
    if (harnessOfAgent(agent) !== modelsHarness) return;
    if (isCliAgent(agent)) {
      agent.configure(selectedModel, effectiveLevel);
      return;
    }
    (agent.state as { model: unknown }).model = buildModel(selectedModel, selectedInfo, chatBaseUrl);
    (agent.state as { thinkingLevel: unknown }).thinkingLevel = effectiveLevel;
  }, [agent, chatBaseUrl, modelsHarness, selectedModel, selectedInfo, effectiveLevel]);
}
