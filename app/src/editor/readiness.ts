import type { OnopsNode } from "./topologyStore";
import type { TopologyWarning } from "../lib/sidecar";
import { isAutomatable } from "../lib/hosts";

/** Kinds that are usually not Devices at all (GNS3's built-ins). */
const UNMANAGED_KINDS = ["switch", "hub", "cloud", "nat"];

/** Derived operational-readiness state for a single device node, used to draw
 *  the badge on the canvas and the summary in the inspector. Merges local
 *  field checks (vendor / mgmt_ip / credential_ref) with structured warnings
 *  returned by the sidecar's /topology validation. */
export type ReadinessStatus =
  | "ready"
  | "simulated"
  | "diagram_only"
  | "unconfigured"
  | "missing_vendor"
  | "missing_ip"
  | "missing_credential"
  | "unsupported_vendor"
  | "duplicate_name"
  | "invalid_mgmt_port"
  | "missing_console"
  | "console_no_credential";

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
  missing_console: "missing_console",
  console_only_vendor: "missing_console",
  console_no_credential: "console_no_credential",
  diagram_only: "diagram_only",
  simulation_unsupported: "unsupported_vendor",
};

const STATUS_PRIORITY: ReadinessStatus[] = [
  "duplicate_name",
  "unsupported_vendor",
  "missing_credential",
  "missing_vendor",
  "missing_console",
  "missing_ip",
  "invalid_mgmt_port",
  "console_no_credential",
  "unconfigured",
  "diagram_only",
  "simulated",
  "ready",
];

// Mirrors CONSOLE_LOGIN_OPTIONAL_VENDORS in the backend's vendors.py: these
// consoles can come up without a login prompt; every other OS asks for one.
const CONSOLE_LOGIN_OPTIONAL = new Set(["vpcs", "cisco_ios", "cisco_xe", "cisco_asa"]);

export function consoleLoginRequired(vendor: string | undefined): boolean {
  return !!vendor && !CONSOLE_LOGIN_OPTIONAL.has(vendor);
}

function pickWorst(a: ReadinessStatus, b: ReadinessStatus): ReadinessStatus {
  return STATUS_PRIORITY.indexOf(a) <= STATUS_PRIORITY.indexOf(b) ? a : b;
}

/** Message for a node whose credential name isn't in the vault. */
export function danglingCredentialMessage(ref: string): string {
  return `Credential "${ref}" isn't in the vault — pick another one or add it.`;
}

/** Whether `node` points at a credential the (unlocked) vault doesn't have.
 *  `knownRefs` is null while the vault is locked: then nothing is known. */
export function hasDanglingCredential(node: OnopsNode, knownRefs: string[] | null): boolean {
  const ref = node.netops?.credential_ref;
  return !!knownRefs && !!ref && !node.netops?.simulated && !knownRefs.includes(ref);
}

export function deriveReadiness(
  node: OnopsNode,
  warnings: TopologyWarning[],
  knownRefs: string[] | null = null,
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
    reasons.push(
      UNMANAGED_KINDS.includes(node.kind)
        ? "Unmanaged — it joins everything linked to it. Pick an OS only if it is a managed device."
        : "No vendor selected — open the inspector to configure.",
    );
  } else if (netops.simulated) {
    status = "simulated";
    reasons.push("Simulated — the Simulator answers its commands, so no address or credential is needed.");
  } else if (!isAutomatable(netops.vendor)) {
    // Not a problem to fix: the OS can't be automated yet, so there is
    // nothing to connect to (the backend's diagram_only info says the same).
    status = "diagram_only";
    reasons.push("Diagram only — commands can't be run on this OS yet.");
  } else if ((netops.transport ?? "ssh") === "console") {
    // Console: no management IP needed, and the credential is optional (the
    // console may not ask for a login); the backend flags it as info.
    if (!netops.console_host || !netops.console_port) {
      status = pickWorst(status, "missing_console");
      reasons.push("Missing console host or port — commands cannot connect.");
    }
    if (!netops.credential_ref && consoleLoginRequired(netops.vendor)) {
      status = pickWorst(status, "missing_credential");
      reasons.push("No credential — this OS always asks for a login on the console. Pick one below.");
    } else if (!netops.credential_ref && netops.vendor !== "vpcs") {
      status = pickWorst(status, "console_no_credential");
      reasons.push(
        "No credential — fine if the console needs no login, otherwise pick one below.",
      );
    }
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

  if (hasDanglingCredential(node, knownRefs)) {
    status = pickWorst(status, "missing_credential");
    reasons.push(danglingCredentialMessage(node.netops!.credential_ref!));
  }

  for (const w of nodeWarnings) {
    // Covered by the local check above, with wording for the inspector.
    if (w.code === "console_no_credential" || w.code === "diagram_only") continue;
    if (w.code === "missing_credential" && (netops?.transport ?? "ssh") === "console") continue;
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
    status === "ready" ||
    status === "simulated" ||
    status === "invalid_mgmt_port" ||
    status === "console_no_credential";

  return { status, reasons, operable };
}

export function statusLabel(status: ReadinessStatus): string {
  switch (status) {
    case "ready":
      return "Ready";
    case "simulated":
      return "Simulated";
    case "diagram_only":
      return "Diagram only";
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
    case "missing_console":
      return "Missing console";
    case "console_no_credential":
      return "No credential";
  }
}

/** CSS class suffix used by the badge / pill (e.g. `readiness-dot ready`). */
export function statusClass(status: ReadinessStatus): string {
  return status;
}
