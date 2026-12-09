import { CONTEXT_WARN_FRACTION, type ContextUse } from "./compaction";
import { formatCost, type SessionUsage } from "./sessionUsage";

/** Below this the context readout stays out of the header. */
const CONTEXT_SHOW_FRACTION = 0.5;

interface Props {
  usage: SessionUsage;
  context: ContextUse;
  /** False for a Claude Code thread on a Claude plan: nothing is billed. */
  showCost?: boolean;
}

/** Quiet readout in the chat header: estimated spend, plus a context ring
 *  once the window is half full. Full numbers are in the tooltip. */
export function ChatStats({ usage, context, showCost = true }: Props) {
  const spent = showCost && usage.input + usage.output > 0;
  if (!spent && context.tokens === 0) return null;
  // Quiet until the window is filling up; the numbers stay on hover.
  const shown = context.fraction >= CONTEXT_SHOW_FRACTION;
  const fraction = Math.min(1, context.fraction);
  const percent = Math.round(fraction * 100);
  const warn = context.fraction >= CONTEXT_WARN_FRACTION;
  const r = 6;
  const circumference = 2 * Math.PI * r;
  const title = [
    context.tokens > 0 &&
      `Context: about ${context.tokens.toLocaleString()} of ${context.window.toLocaleString()} tokens (${percent}%). ` +
        "Older messages are summarized automatically near the limit, or run /compact.",
    spent &&
      `Estimated spend: ${formatCost(usage.cost)} (${usage.input.toLocaleString()} tokens in, ` +
        `${usage.output.toLocaleString()} out, at the model's listed prices).`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div className={`chat-stats${warn ? " warn" : ""}`} title={title} aria-label={title}>
      {shown && (
        <span className="context-meter">
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" className="context-ring">
        <circle cx="8" cy="8" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="2.2" />
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke={warn ? "var(--warn)" : "var(--accent)"}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={`${Math.max(0.6, fraction * circumference)} ${circumference}`}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span>Context {percent}%</span>
        </span>
      )}
      {spent && <span className="chat-cost">{formatCost(usage.cost)}</span>}
    </div>
  );
}
