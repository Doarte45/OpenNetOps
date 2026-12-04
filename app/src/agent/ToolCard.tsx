// A tool call and its result as one card in the transcript, plus the parsing
// of run_commands results it needs.
import { memo } from "react";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { describePath, useSimPath, type SimPath } from "../lib/simPath";
import { EntityLink } from "./EntityLink";
import { isRejected } from "./tools";
import { IconCheck, IconChevronDown, IconClose } from "../ui/icons";

/** A content block of a stored transcript message. */
export interface StoredBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
}

/** A transcript message as persisted; which fields are set depends on `role`. */
export interface StoredMessage {
  role?: string;
  content?: StoredBlock[];
  toolCallId?: string;
  toolName?: string;
  details?: unknown;
  isError?: boolean;
  stopReason?: string;
}

/** The text blocks of a message, joined. */
export function textOf(blocks: StoredBlock[] = [], sep = "\n"): string {
  return blocks
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join(sep);
}

/** Device names in a tool call as clickable chips, comma-separated. */
function DeviceChips({ names }: { names: string[] }) {
  return (
    <>
      {names.map((name, i) => (
        <span key={`${name}-${i}`}>
          {i > 0 && ", "}
          <EntityLink entity={{ kind: "device", name }} />
        </span>
      ))}
    </>
  );
}

/** Build a one-line summary of a tool call's args for the chip — domain-aware
 *  so the common case (run_commands) shows something useful at a glance, with
 *  the target devices clickable. */
function summarizeToolArgs(name: string, args: unknown): React.ReactNode {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  if (name === "run_commands" && Array.isArray(a.batches)) {
    const batches = a.batches as Record<string, unknown>[];
    const n = batches.length;
    const first = batches[0];
    const mode = first?.mode as string | undefined;
    const devices = batches
      .map((b) => b?.device)
      .filter((d): d is string => typeof d === "string" && d.length > 0);
    if (n === 1 && first) {
      const cmds = (first.commands as string[] | undefined) ?? [];
      return (
        <>
          {cmds.length} {mode === "config" ? "config " : ""}command{cmds.length === 1 ? "" : "s"} on{" "}
          {devices.length ? <DeviceChips names={devices} /> : "?"}
        </>
      );
    }
    return (
      <>
        {n} batches in parallel{mode === "config" ? " (config)" : ""}
        {devices.length > 0 && (
          <>
            {" on "}
            <DeviceChips names={[...new Set(devices)]} />
          </>
        )}
      </>
    );
  }
  if (name === "list_devices") return null;
  if (name === "check_state") return (a.refresh ? "re-checked every device" : null);
  // Generic fallback: list keys.
  const keys = Object.keys(a);
  return keys.length === 0 ? null : keys.join(", ");
}

function toolVerb(name: string, args: unknown): string {
  if (name === "run_commands") {
    const batches = (args as { batches?: { mode?: string }[] } | null)?.batches ?? [];
    return batches.some((b) => b?.mode === "config") ? "Configured" : "Ran";
  }
  const verbs: Record<string, string> = {
    list_devices: "Listed devices",
    check_state: "Checked state",
    generate_topology: "Generated topology",
    add_nodes: "Added nodes",
    add_links: "Added links",
    remove_items: "Removed items",
    update_node: "Updated node",
    relayout: "Re-laid out the diagram",
    arrange_nodes: "Arranged nodes",
  };
  return verbs[name] ?? name.replace(/_/g, " ");
}

export interface ParsedBatch {
  device: string;
  ok: boolean;
  error: string | null;
  results: ParsedCommand[];
}

interface ParsedCommand {
  command: string;
  output: string;
  duration_ms?: number;
  /** A simulated ping/traceroute's path. */
  sim_path?: SimPath | null;
}

const PATH_BUTTON = {
  marginLeft: 8, padding: "1px 7px", fontSize: 11, borderRadius: 6, cursor: "pointer",
  border: "1px solid var(--terminal-faint)", background: "transparent", color: "inherit",
} as const;

/** One command and its output; a simulated probe can be drawn on the canvas. */
function TerminalCommand({ device, result: r }: { device: string; result: ParsedCommand }) {
  const showPath = useSimPath((st) => st.show);
  return (
    <div className="terminal-cmd">
      <div className="terminal-line">
        <span className="prompt">{device}#</span>
        <span className="terminal-command">{r.command}</span>
        {typeof r.duration_ms === "number" && (
          <span className="terminal-dur">{(r.duration_ms / 1000).toFixed(1)}s</span>
        )}
        {r.sim_path && (
          <button
            onClick={() => showPath(r.sim_path!)}
            title={describePath(r.sim_path)}
            style={PATH_BUTTON}
          >
            Show on canvas
          </button>
        )}
      </div>
      <pre>{r.output}</pre>
    </div>
  );
}

function isParsedBatch(b: unknown): b is ParsedBatch {
  return (
    !!b &&
    typeof b === "object" &&
    typeof (b as ParsedBatch).device === "string" &&
    typeof (b as ParsedBatch).ok === "boolean" &&
    Array.isArray((b as ParsedBatch).results)
  );
}

function batchList(v: unknown): ParsedBatch[] | null {
  const list = Array.isArray(v)
    ? v
    : v && typeof v === "object" && Array.isArray((v as { batches?: unknown }).batches)
      ? (v as { batches: unknown[] }).batches
      : null;
  const batches = list ? list.filter(isParsedBatch) : [];
  // Nothing usable: let the caller fall back to the legacy JSON text.
  return batches.length > 0 ? batches : null;
}

/** Legacy fallback: a result whose text is the JSON `{batches: [...]}`. */
function parseBatches(text: string): ParsedBatch[] | null {
  try {
    return batchList(JSON.parse(text));
  } catch {
    return null;
  }
}

/** The per-device batches of a run_commands result (agent tool or quick
 *  action), so they render as terminal output with per-device status. The
 *  tool puts human-readable text in `content` and the structured
 *  BatchResult[] in `details`; older records may only have JSON text. */
export function batchesFromResult(details: unknown, text: string): ParsedBatch[] | null {
  return batchList(details) ?? parseBatches(text);
}

export type ToolCardState = "running" | "skipped" | "rejected" | "failed" | "ok";

/** Status of a tool card: what to colour it and how many batches failed. */
export function toolCardStatus(
  name: string,
  result: StoredMessage | undefined,
  stopped?: boolean,
): { state: ToolCardState; rejected: boolean; batches: ParsedBatch[] | null; failed: number } {
  if (!result) return { state: stopped ? "skipped" : "running", rejected: false, batches: null, failed: 0 };
  const rejected = isRejected(result.details);
  const batches =
    !rejected && name === "run_commands" ? batchesFromResult(result.details, textOf(result.content)) : null;
  const failed = batches && batches.length > 0
    ? batches.filter((b) => !b.ok).length
    : result.isError
      ? 1
      : 0;
  const state: ToolCardState = rejected ? "rejected" : failed || result.isError ? "failed" : "ok";
  return { state, rejected, batches, failed };
}

export function ToolResultBubble({
  name,
  content,
  details,
  isError,
  enter,
}: {
  name: string;
  content: StoredBlock[];
  details?: unknown;
  isError?: boolean;
  enter?: boolean;
}) {
  const text = textOf(content);
  const batches = name === "run_commands" ? batchesFromResult(details, text) : null;
  if (batches && batches.length > 0) {
    const lines = batches.reduce(
      (n, b) => n + b.results.reduce((m, r) => m + String(r.output ?? "").split("\n").length + 1, 0),
      0,
    );
    const failed = batches.filter((b) => !b.ok).length;
    return (
      <div className={`msg toolresult${failed ? " failed" : ""}${enter ? " enter" : ""}`}>
        <details open={failed > 0 || lines <= 18}>
          <summary className="tool-head">
            <span className={`tool-status ${failed ? "err" : "ok"}`} aria-hidden="true">
              {failed ? <IconClose size={10} /> : <IconCheck size={10} />}
            </span>
            <span className="tool-verb">Output</span>
            <span className="tool-summary">
              {batches.map((b) => b.device).join(", ")}
              {failed > 0 && ` · ${failed} failed`}
            </span>
            <span className="tool-chevron" aria-hidden="true"><IconChevronDown size={12} /></span>
          </summary>
          <div className="terminal">
            {batches.map((b, i) => (
              <div key={i} className="terminal-batch">
                {b.error && <div className="terminal-error">{b.device}: {b.error}</div>}
                {b.results.map((r, j) => <TerminalCommand key={j} device={b.device} result={r} />)}
              </div>
            ))}
          </div>
        </details>
      </div>
    );
  }
  const lineCount = text.split("\n").length;
  return (
    <div className={`msg toolresult${isError ? " failed" : ""}${enter ? " enter" : ""}`}>
      <details open={isError || lineCount <= 12}>
        <summary className="tool-head">
          <span className={`tool-status ${isError ? "err" : "ok"}`} aria-hidden="true">
            {isError ? <IconClose size={10} /> : <IconCheck size={10} />}
          </span>
          <span className="tool-verb">Result</span>
          <span className="tool-summary">
            {lineCount} line{lineCount === 1 ? "" : "s"}
          </span>
          <span className="tool-chevron" aria-hidden="true"><IconChevronDown size={12} /></span>
        </summary>
        <div className="terminal"><pre>{text}</pre></div>
      </details>
    </div>
  );
}

export function RejectedBubble({ name, content, enter }: { name: string; content: StoredBlock[]; enter?: boolean }) {
  const text = textOf(content, " ");
  return (
    <div className={`msg toolresult rejected${enter ? " enter" : ""}`}>
      <div className="tool-head">
        <span className="tool-status err" aria-hidden="true"><IconClose size={10} /></span>
        <span className="tool-verb">Rejected</span>
        <span className="tool-summary">{name.replace(/_/g, " ")}</span>
      </div>
      <div className="rejected-note">{text}</div>
    </div>
  );
}

/** Map of toolCallId → its toolResult message, so a call and its output
 *  render as one card. */
export type ToolResults = Map<string, StoredMessage>;

/** A feature's own body for a tool's card (e.g. check_state findings), or
 *  null for the default. Passed in so this module needn't import features. */
export type ToolBodyRenderer = (name: string, result: StoredMessage) => React.ReactNode | null;

/** A tool call and (once it arrives) its result, as one collapsible card:
 *  status · what ran · where, with the output below. */
export const ToolCard = memo(function ToolCard({
  name,
  args,
  result,
  enter,
  stopped,
  expanded,
  renderBody,
}: {
  name: string;
  args: unknown;
  result: StoredMessage | undefined;
  enter?: boolean;
  /** Always open, however long the output (quick actions: the user asked
   *  for exactly this output). */
  expanded?: boolean;
  /** The turn was stopped or errored, so a call with no result never ran. */
  stopped?: boolean;
  renderBody?: ToolBodyRenderer;
}) {
  const summary = summarizeToolArgs(name, args);
  const callBatches =
    name === "run_commands"
      ? ((args as { batches?: { device?: string; commands?: string[] }[] } | null)?.batches ?? [])
      : null;
  const text = textOf(result?.content);
  const { state, rejected, batches, failed } = toolCardStatus(name, result, stopped);
  const lines = batches
    ? batches.reduce(
        (n, b) => n + b.results.reduce((m, r) => m + String(r.output ?? "").split("\n").length + 1, 0),
        0,
      )
    : text.split("\n").length;
  const hasBody = rejected || !!text || (callBatches?.length ?? 0) > 0 || !!args;

  const head = (
    <>
      <span className={`tool-status ${state}`} aria-hidden="true">
        {state === "running" ? (
          <span className="tool-spinner" />
        ) : state === "skipped" ? (
          <span className="tool-skipped-dash" />
        ) : state === "ok" ? (
          <IconCheck size={10} />
        ) : (
          <IconClose size={10} />
        )}
      </span>
      <span className="tool-verb">{rejected ? "Rejected" : toolVerb(name, args)}</span>
      {summary && <span className="tool-summary">{summary}</span>}
      {failed > 0 && batches && batches.length > 0 && <span className="tool-flag">{failed} failed</span>}
      {state === "skipped" && <span className="tool-flag muted">Not run</span>}
    </>
  );

  let body: React.ReactNode = null;
  const custom = result && renderBody ? renderBody(name, result) : null;
  if (custom) {
    body = custom;
  } else if (rejected) {
    body = <div className="rejected-note">{text}</div>;
  } else if (batches && batches.length > 0) {
    body = (
      <div className="terminal">
        {batches.map((b, i) => (
          <div key={i} className="terminal-batch">
            {b.error && <div className="terminal-error">{b.device}: {b.error}</div>}
            {b.results.map((r, j) => <TerminalCommand key={j} device={b.device} result={r} />)}
          </div>
        ))}
      </div>
    );
  } else if (callBatches && callBatches.length > 0) {
    // Still running (or a result we couldn't parse): show what was sent.
    body = (
      <div className="terminal">
        {callBatches.map((b, i) =>
          (b.commands ?? []).map((c, j) => (
            <div key={`${i}-${j}`} className="terminal-line">
              <span className="prompt">{b.device}#</span>
              <span className="terminal-command">{c}</span>
            </div>
          )),
        )}
        {text && <pre>{text}</pre>}
      </div>
    );
  } else if (text) {
    body = <div className="terminal"><pre>{text}</pre></div>;
  } else if (args && typeof args === "object" && Object.keys(args as object).length > 0) {
    body = <div className="terminal"><pre>{JSON.stringify(args, null, 2)}</pre></div>;
  }

  return (
    <div className={`msg toolcard ${state}${enter ? " enter" : ""}`}>
      {hasBody && body ? (
        <details open={expanded || name === "check_state" || state !== "ok" || lines <= 18}>
          <summary className="tool-head">
            {head}
            <span className="tool-chevron" aria-hidden="true"><IconChevronDown size={12} /></span>
          </summary>
          {body}
        </details>
      ) : (
        <div className="tool-head">{head}</div>
      )}
    </div>
  );
});

/** What the agent is busy with right now, derived from the AgentEvent stream. */
