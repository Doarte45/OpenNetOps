import type { OnopsNode } from "./topologyStore";
import type { TopologyWarning } from "../lib/sidecar";

/** Derived operational-readiness state for a single device node, used to draw
 *  the badge on the canvas and the summary in the inspector. Merges local
 *  field checks (vendor / mgmt_ip / credential_ref) with structured warnings
 *  returned by the sidecar's /topology validation. */
export type ReadinessStatus =
  | "ready"
  | "fake"
  | "unconfigured"
  | "missing_vendor"
  | "missing_ip"
  | "missing_credential"
  | "unsupported_vendor"
  | "duplicate_name"
  | "invalid_mgmt_port";

export interface Readiness {
  status: ReadinessStatus;
  /** Human-readable reasons, ordered by severity. The first entry is what
   *  the badge tooltip shows. */
  reasons: string[];
  /** Whether the executor could plausibly act on this device. */
  operable: boolean;
}

// Codes here must stay in sync with `opennetops_backend/topology.py`'s
// TopologyWarning.code values.
const STATUS_FROM_CODE: Record<string, ReadinessStatus> = {
  missing_vendor: "missing_vendor",
  missing_mgmt_ip: "missing_ip",
  missing_credential: "missing_credential",
  unsupported_vendor: "unsupported_vendor",
  duplicate_name: "duplicate_name",
  invalid_mgmt_port: "invalid_mgmt_port",
};

const STATUS_PRIORITY: ReadinessStatus[] = [
  "duplicate_name",
  "unsupported_vendor",
  "missing_credential",
  "missing_vendor",
  "missing_ip",
  "invalid_mgmt_port",
  "unconfigured",
  "fake",
  "ready",
];

function pickWorst(a: ReadinessStatus, b: ReadinessStatus): ReadinessStatus {
  return STATUS_PRIORITY.indexOf(a) <= STATUS_PRIORITY.indexOf(b) ? a : b;
}

export function deriveReadiness(
  node: OnopsNode,
  warnings: TopologyWarning[],
): Readiness {
  // Backend warnings keyed to this node (by id or by name) come first because
  // they reflect the executor's actual view of the topology.
  const nodeWarnings = warnings.filter(
    (w) => w.node_id === node.id || (w.node_name && w.node_name === node.name),
  );

  let status: ReadinessStatus = "ready";
  const reasons: string[] = [];

  // Local checks. These mirror what isConfigured() used to express, but with
  // granular reasons so the inspector can list them.
  const netops = node.netops;
  if (!netops || !netops.vendor) {
    status = "unconfigured";
    reasons.push("No vendor selected — open the inspector to configure.");
  } else if (netops.vendor === "fake") {
    status = "fake";
    reasons.push("Commands are answered locally — no SSH or credentials needed.");
  } else {
    if (!netops.mgmt_ip) {
      status = pickWorst(status, "missing_ip");
      reasons.push("Missing management IP — commands cannot connect.");
    }
    if (!netops.credential_ref) {
      status = pickWorst(status, "missing_credential");
      reasons.push("No credential reference selected.");
    }
  }

  for (const w of nodeWarnings) {
    const mapped = STATUS_FROM_CODE[w.code];
    if (mapped) status = pickWorst(status, mapped);
    // Skip duplicate "missing X" messages between local + backend.
    if (!reasons.includes(w.message)) reasons.push(w.message);
  }

  // Ready trumps reasons only when the list is empty.
  if (status === "ready" && reasons.length === 0) {
    reasons.push("Ready — vendor and credentials configured.");
  }

  const operable =
    status === "ready" || status === "fake" || status === "invalid_mgmt_port";

  return { status, reasons, operable };
}

export function statusLabel(status: ReadinessStatus): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "fake":
      return "Simulated";
    case "unconfigured":
      return "Unconfigured";
    case "missing_vendor":
      return "Missing vendor";
    case "missing_ip":
      return "Missing IP";
    case "missing_credential":
      return "Missing credential";
    case "unsupported_vendor":
      return "Unsupported vendor";
    case "duplicate_name":
      return "Duplicate name";
    case "invalid_mgmt_port":
      return "Invalid port";
  }
}

/** CSS class suffix used by the badge / pill (e.g. `readiness-dot ready`). */
export function statusClass(status: ReadinessStatus): string {
  return status;
}
