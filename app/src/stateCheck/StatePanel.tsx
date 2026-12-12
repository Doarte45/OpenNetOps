import { useState, type ReactNode } from "react";
import type { SidecarClient } from "../lib/sidecar";
import type { OperationRunner } from "../agent/operationRunner";
import { useTopology } from "../editor/topologyStore";
import { useCanvasHighlight } from "../editor/canvasHighlight";
import { Markdown } from "../agent/Markdown";
import { runStateCheck, useStateCheck, writeSummary } from "./stateCheckStore";
import { areaLabel, ifaceKey } from "./areas";
import { SUPPORTED_LABEL } from "./profiles";
import type { DeviceResult, Finding, Health, Snapshot } from "./types";

const SEV_WORD = { err: "error", warn: "warning", info: "note" } as const;

function time(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

interface Props {
  header: ReactNode;
  sidecar: SidecarClient | null;
  /** Null until the sidecar is up. */
  runner: OperationRunner | null;
  /** Hand the findings to the agent chat. */
  onAskAgent: () => void;
}

/** Side-panel view for "Check state": run it, read the summary and the
 *  findings (each with its evidence), and drill into each device. */
export function StatePanel({ header, sidecar, runner, onAskAgent }: Props) {
  const running = useStateCheck((s) => s.running);
  const progress = useStateCheck((s) => s.progress);
  const snapshot = useStateCheck((s) => s.snapshot);
  const summary = useStateCheck((s) => s.summary);
  const error = useStateCheck((s) => s.error);
  const nodes = useTopology((s) => s.nodes);

  const total = Object.keys(progress).length;
  const done = Object.values(progress).filter((p) => p === "done" || p === "failed").length;

  function check() {
    if (!sidecar || !runner || running) return;
    void runStateCheck({ sidecar, runner, summarize: true });
  }

  return (
    <aside className="side-panel state-panel">
      {header}
      <div className="side-panel-body state-body">
        <div className="state-actions">
          <button className="btn primary state-check-btn" disabled={!sidecar || running} onClick={check}>
            {running ? `Checking… ${done}/${total}` : snapshot ? "Check again" : "Check state"}
          </button>
          {snapshot && !running && (
            <span className="state-meta">
              {time(snapshot.at)} · {(snapshot.durationMs / 1000).toFixed(0)} s
            </span>
          )}
        </div>
        {error && <div className="state-error">{error}</div>}

        {running && (
          <div className="state-progress">
            {Object.entries(progress).map(([id, p]) => (
              <span key={id} className={`state-progress-chip ${p}`}>
                {p === "running" || p === "pending" ? <span className="tool-spinner" /> : p === "done" ? "✓" : "✕"}
                {nodes.find((n) => n.id === id)?.name ?? id}
              </span>
            ))}
          </div>
        )}

        {!snapshot && !running && (
          <p className="hint">
            Runs read-only show commands on every running device, compares both ends of each link
            (state, addressing, MTU, OSPF areas and adjacencies) and summarizes what it finds. The
            results show on the canvas too. {SUPPORTED_LABEL} only for now.
          </p>
        )}

        {snapshot && (
          <>
            <SummaryCard snapshot={snapshot} summary={summary} sidecar={sidecar} />
            <Findings findings={snapshot.findings} />
            <Devices snapshot={snapshot} />
            {snapshot.findings.some((f) => f.severity !== "info") && (
              <button className="btn state-ask" onClick={onAskAgent}>
                Ask the agent about these findings →
              </button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function SummaryCard({
  snapshot,
  summary,
  sidecar,
}: {
  snapshot: Snapshot;
  summary: ReturnType<typeof useStateCheck.getState>["summary"];
  sidecar: SidecarClient | null;
}) {
  return (
    <div className="state-summary">
      <div className="state-summary-label">Summary</div>
      {summary.status === "loading" && <div className="state-summary-wait">Writing a summary…</div>}
      {summary.status === "ready" && summary.text && <Markdown text={summary.text} />}
      {summary.status === "agent" && (
        <div className="state-summary-wait">The agent ran this check; its answer is in the chat.</div>
      )}
      {(summary.status === "error" || summary.status === "idle") && (
        <div className="state-summary-wait">
          {summary.status === "error" ? "Couldn't write a summary. " : ""}
          {sidecar && (
            <button className="link-button" onClick={() => void writeSummary(sidecar, snapshot)}>
              {summary.status === "error" ? "Try again" : "Write a summary"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Findings({ findings }: { findings: Finding[] }) {
  const selected = useStateCheck((s) => s.selectedFindingId);
  const select = useStateCheck((s) => s.selectFinding);
  const setLens = useStateCheck((s) => s.setLens);

  const counts = (["err", "warn", "info"] as const)
    .map((s) => [s, findings.filter((f) => f.severity === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${SEV_WORD[s]}${n === 1 ? "" : "s"}`);

  return (
    <section className="state-section">
      <div className="state-section-title">Findings{counts.length ? ` · ${counts.join(" · ")}` : ""}</div>
      {findings.length === 0 && <div className="state-ok-note">✓ No problems found.</div>}
      {findings.map((f) => {
        const open = selected === f.id;
        return (
          <div key={f.id} className={`state-finding ${f.severity}${open ? " open" : ""}`}>
            <button
              className="state-finding-head"
              aria-expanded={open}
              onMouseEnter={() => useCanvasHighlight.getState().setHovered(f.nodeIds)}
              onMouseLeave={() => useCanvasHighlight.getState().setHovered([])}
              onClick={() => {
                select(open ? null : f.id);
                if (!open) {
                  if (useStateCheck.getState().lens === "physical") setLens("health");
                  useCanvasHighlight.getState().pulseNodes(f.nodeIds);
                }
              }}
            >
              <span className={`state-dot ${f.severity}`} />
              <span className="state-finding-text">
                <span className="state-finding-title">{f.title}</span>
                <span className="state-finding-detail">{f.detail}</span>
              </span>
            </button>
            {open && f.evidence.length > 0 && (
              <pre className="state-evidence">
                {f.evidence.map((e) => `${e.device}$ ${e.command}\n  ${e.excerpt}`).join("\n")}
              </pre>
            )}
          </div>
        );
      })}
    </section>
  );
}

function Devices({ snapshot }: { snapshot: Snapshot }) {
  const list = Object.values(snapshot.devices)
    .filter((d) => !(d.status === "skipped" && d.quiet))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return (
    <section className="state-section">
      <div className="state-section-title">Devices</div>
      {list.map((d) => (
        <DeviceDetails key={d.nodeId} d={d} health={snapshot.nodeHealth[d.nodeId] ?? "unknown"} snapshot={snapshot} />
      ))}
    </section>
  );
}

function DeviceDetails({ d, health, snapshot }: { d: DeviceResult; health: Health; snapshot: Snapshot }) {
  const [open, setOpen] = useState(false);
  const role =
    d.status === "ok"
      ? [
          d.facts.ospf?.routerId ? `RID ${d.facts.ospf.routerId}` : d.facts.ospf ? "" : "no OSPF",
          snapshot.ospf?.abrs.includes(d.nodeId) ? "ABR" : "",
          snapshot.ospf?.asbrs.includes(d.nodeId) ? "ASBR" : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : d.status === "skipped"
        ? "not checked"
        : "unreachable";
  return (
    <details className="state-device" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <span className={`state-dot ${health}`} />
        <span className="state-device-name">{d.name}</span>
        <span className="state-device-role">{role}</span>
      </summary>
      {open && <DeviceBody d={d} />}
    </details>
  );
}

function DeviceBody({ d }: { d: DeviceResult }) {
  if (d.status === "skipped") return <div className="state-device-note">{d.reason}.</div>;
  if (d.status === "failed")
    return (
      <>
        <div className="state-device-note err">{d.error}</div>
        <RawOutputs raw={d.raw} />
      </>
    );
  const f = d.facts;
  const rows = f.interfaces.filter((i) => i.name !== "lo" || f.ospf?.interfaces.some((o) => o.name === "lo"));
  return (
    <>
      <div className="state-table-wrap">
        <table className="state-table">
          <thead>
            <tr>
              <th>If</th>
              <th>State</th>
              <th>Area</th>
              <th>Neighbor</th>
              <th>Address</th>
              <th>MTU</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((i) => {
              const o = f.ospf?.interfaces.find((x) => ifaceKey(x.name) === ifaceKey(i.name));
              const nbrs = f.ospf?.neighbors.filter((n) => ifaceKey(n.iface) === ifaceKey(i.name)) ?? [];
              const st = i.adminUp === false ? "admin-down" : i.operUp ? "up" : "down";
              return (
                <tr key={i.name}>
                  <td className="net">{i.name}</td>
                  <td className={st === "up" ? "" : st === "down" ? "bad" : "warn"}>{st}</td>
                  <td>{o ? `${areaLabel(o.area)}${o.passive ? " (passive)" : ""}` : "–"}</td>
                  <td className={nbrs.some((n) => !/^(full|2-way)$/i.test(n.state)) ? "bad" : ""}>
                    {nbrs.map((n) => `${n.routerId} ${n.state}`).join(", ") || (o && !o.passive ? "none" : "–")}
                  </td>
                  <td className="net">{i.addrs.filter((a) => !a.startsWith("127.")).join(" ") || "–"}</td>
                  <td>{i.mtu ?? "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {f.notes.length > 0 && <div className="state-device-note">{f.notes.join(" ")}</div>}
      <RawOutputs raw={f.raw} />
    </>
  );
}

function RawOutputs({ raw }: { raw: { command: string; output: string }[] }) {
  if (raw.length === 0) return null;
  return (
    <details className="state-raw">
      <summary>Raw output ({raw.length} commands)</summary>
      {raw.map((r, i) => (
        <div key={i} className="state-raw-cmd">
          <div className="state-raw-line">$ {r.command}</div>
          <pre>{r.output || "(no output)"}</pre>
        </div>
      ))}
    </details>
  );
}
