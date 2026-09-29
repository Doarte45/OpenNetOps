import { CONTEXT_WARN_FRACTION, type ContextUse } from "./compaction";
import { formatCost, type SessionUsage } from "./sessionUsage";

interface Props {
  usage: SessionUsage;
  context: ContextUse;
}

/** Readouts shown in the chat header for the active chat: estimated spend
 *  and how full the model's context window is. */
export function ChatStats({ usage, context }: Props) {
  const spent = usage.input + usage.output > 0;
  if (!spent && context.tokens === 0) return null;
  const percent = Math.min(100, Math.round(context.fraction * 100));
  const warn = context.fraction >= CONTEXT_WARN_FRACTION;
  return (
    <div className="chat-stats">
      {context.tokens > 0 && (
        <span
          className={`context-meter${warn ? " warn" : ""}`}
          title={
            `Context: about ${context.tokens.toLocaleString()} of ` +
            `${context.window.toLocaleString()} tokens. ` +
            "Older messages are summarized automatically near the limit, or run /compact."
          }
        >
          <span className="context-meter-bar" aria-hidden="true">
            <span style={{ width: `${percent}%` }} />
          </span>
          {percent}%
        </span>
      )}
      {spent && (
        <span
          title={
            `Estimated spend for this chat: ${usage.input.toLocaleString()} tokens in, ` +
            `${usage.output.toLocaleString()} out, at the model's listed prices.`
          }
        >
          {formatCost(usage.cost)}
        </span>
      )}
    </div>
  );
}
