// How a tool call reads in the chat: its one-line summary and verb, the
// per-device batches of a run_commands result, and the card's status.

import type { ReactNode } from "react";
import { EntityLink } from "./EntityLink";
import { isRejected } from "./tools";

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
export function summarizeToolArgs(name: string, args: unknown): ReactNode {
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

export function toolVerb(name: string, args: unknown): string {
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
  results: { command: string; output: string; duration_ms?: number }[];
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
  result: { details?: unknown; isError?: boolean; content?: unknown[] } | undefined,
  stopped?: boolean,
): { state: ToolCardState; rejected: boolean; batches: ParsedBatch[] | null; failed: number } {
  if (!result) return { state: stopped ? "skipped" : "running", rejected: false, batches: null, failed: 0 };
  const rejected = isRejected(result.details);
  const batches =
    !rejected && name === "run_commands" ? batchesFromResult(result.details, resultText(result)) : null;
  const failed = batches && batches.length > 0
    ? batches.filter((b) => !b.ok).length
    : result.isError
      ? 1
      : 0;
  const state: ToolCardState = rejected ? "rejected" : failed || result.isError ? "failed" : "ok";
  return { state, rejected, batches, failed };
}

/** The text parts of a tool result, one per line. */
export function resultText(result: { content?: unknown[] } | undefined): string {
  return (result?.content ?? [])
    .flatMap((c) => {
      const part = c as { type?: unknown; text?: unknown };
      return part.type === "text" && typeof part.text === "string" ? [part.text] : [];
    })
    .join("\n");
}
