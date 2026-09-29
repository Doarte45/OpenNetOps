import { formatCost, type SessionUsage } from "./sessionUsage";

interface Props {
  usage: SessionUsage;
}

/** Readouts shown in the chat header for the active chat. */
export function ChatStats({ usage }: Props) {
  const tokens = usage.input + usage.output;
  if (tokens === 0) return null;
  return (
    <div className="chat-stats">
      <span
        title={
          `Estimated spend for this chat: ${usage.input.toLocaleString()} tokens in, ` +
          `${usage.output.toLocaleString()} out, at the model's listed prices.`
        }
      >
        {formatCost(usage.cost)}
      </span>
    </div>
  );
}
