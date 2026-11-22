import type { AgentHarness } from "../types/api";

const MARK: Record<AgentHarness, { short: string; title: string }> = {
  claude: { short: "CC", title: "Claude Code" },
  codex: { short: "CX", title: "Codex" },
  antigravity: { short: "AG", title: "Antigravity" },
  pi: { short: "OR", title: "OpenRouter (pi agent)" },
};

/** Small tag naming the harness a thread runs on: in the thread list and on
 *  the composer's harness chip, so the two read as the same thing. */
export function HarnessMark({ harness, labelled = true }: { harness: AgentHarness; labelled?: boolean }) {
  const { short, title } = MARK[harness];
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
