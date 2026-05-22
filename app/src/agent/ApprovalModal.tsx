import type { ApprovalDecision, ApprovalRequest } from "./tools";

interface Props {
  request: ApprovalRequest;
  onDecide(decision: ApprovalDecision): void;
}

/** Inline approval bubble rendered inside the chat transcript. */
export function ApprovalBubble({ request, onDecide }: Props) {
  return (
    <div className="msg approval">
      <div className="header">approval required</div>
      The agent wants to push the following config-mode commands. Review carefully —
      these will be applied over SSH if you approve.
      {request.batches.map((b, i) => (
        <div key={i}>
          <div style={{ marginTop: 10, fontSize: 12, opacity: 0.8 }}>
            {b.device} · mode: {b.mode}
          </div>
          <pre>{b.commands.join("\n")}</pre>
        </div>
      ))}
      <div className="actions">
        <button className="reject" onClick={() => onDecide("reject")}>Reject</button>
        <button className="approve" onClick={() => onDecide("approve")}>Approve &amp; Run</button>
      </div>
    </div>
  );
}
