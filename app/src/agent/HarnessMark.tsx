import type { AgentHarness } from "../types/harness";
import { HARNESSES } from "./harnessRegistry";

/** Small tag naming the harness a thread runs on: in the thread list and on
 *  the composer's harness chip, so the two read as the same thing. */
export function HarnessMark({ harness, labelled = true }: { harness: AgentHarness; labelled?: boolean }) {
  const { mark: short, markTitle: title } = HARNESSES[harness];
  return (
    <span
      className={`harness-mark ${harness}`}
      title={labelled ? title : undefined}
      aria-label={labelled ? title : undefined}
      aria-hidden={labelled ? undefined : true}
    >
      {short}
    </span>
  );
}
