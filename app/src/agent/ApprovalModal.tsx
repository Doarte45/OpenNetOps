import type { ApprovalDecision, ApprovalRequest, TopologyChangeSummary } from "./tools";

interface Props {
  request: ApprovalRequest;
  onDecide(decision: ApprovalDecision): void;
}

const LIST_LIMIT = 20;

function itemList(prefix: string, items: string[]): string {
  const shown = items.slice(0, LIST_LIMIT);
  const extra = items.length - shown.length;
  return `${prefix} ${shown.join(", ")}${extra > 0 ? ` …and ${extra} more` : ""}`;
}

function TopologySummary({ summary }: { summary: TopologyChangeSummary }) {
  const blocks: string[] = [];
  if (summary.removedNodes.length) blocks.push(itemList("− nodes:", summary.removedNodes));
  if (summary.removedLinks.length) blocks.push(itemList("− links:", summary.removedLinks));
  if (summary.addedNodes.length) blocks.push(itemList("+ nodes:", summary.addedNodes));
  if (summary.addedLinks.length) blocks.push(itemList("+ links:", summary.addedLinks));
  return (
    <div>
      <div style={{ marginTop: 10, fontWeight: 600 }}>{summary.title}</div>
      <div style={{ marginTop: 4, fontSize: 12, opacity: 0.8 }}>
        Nodes: {summary.before.nodes} → {summary.after.nodes} · Links:{" "}
        {summary.before.links} → {summary.after.links}
      </div>
      {blocks.length > 0 && <pre>{blocks.join("\n")}</pre>}
      {summary.note && (
        <div style={{ marginTop: 4, fontSize: 12, opacity: 0.8 }}>{summary.note}</div>
      )}
    </div>
  );
}

/** Inline approval bubble rendered inside the chat transcript. */
export function ApprovalBubble({ request, onDecide }: Props) {
  return (
    <div className="msg approval">
      <div className="header">approval required</div>
      {request.kind === "commands" ? (
        <>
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
        </>
      ) : (
        <>
          The agent wants to modify the topology diagram. Review the change — it will
          apply as a single undoable edit.
          <TopologySummary summary={request.summary} />
        </>
      )}
      <div className="actions">
        <button className="reject" onClick={() => onDecide("reject")}>Reject</button>
        <button className="approve" onClick={() => onDecide("approve")}>
          {request.kind === "commands" ? "Approve & Run" : "Approve & Apply"}
        </button>
      </div>
    </div>
  );
}
