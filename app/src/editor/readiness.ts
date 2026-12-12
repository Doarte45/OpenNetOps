import type { OnopsNode } from "./topologyStore";
import type { TopologyWarning } from "../lib/sidecar";
import { CONSOLE_ONLY_VENDORS, effectiveTransport, isAutomatable } from "../lib/hosts";
import { isHostKind, isUnmanagedKind } from "../lib/kinds";

/** Derived operational-readiness state for a single device node, used to draw
 *  the badge on the canvas and the summary in the inspector. Local field
 *  checks (vendor / transport / mgmt_ip / credential_ref) own every problem
 *  with one field; the sidecar's /topology warnings add the rest. */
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
  /** The reasons that are problems to fix, for the inspector's issue count:
   *  not a line that only describes a Ready, Simulated, diagram-only or
   *  unmanaged one. */
  issues: string[];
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

/** Backend codes the local checks above already cover, with wording written
 *  for the inspector. Their backend message is left to the validation panel. */
const LOCAL_CODES = new Set([
  "missing_vendor",
  "missing_mgmt_ip",
  "missing_credential",
  "missing_console",
  "console_only_vendor",
  "console_no_credential",
  "diagram_only",
]);

/** States that are a description, not a problem to fix. */
const NOT_ISSUES: (ReadinessStatus | undefined)[] = ["ready", "simulated", "diagram_only"];

/** A backend message inside its own Device's inspector: without the
 *  "Name: " prefix the sidecar adds for the agent and the validation panel. */
function withoutNodeName(message: string, name: string): string {
  if (!name || !message.startsWith(`${name}: `)) return message;
  const rest = message.slice(name.length + 2);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** `warnings` should already be current for `node` (see currentWarnings). */
export function deriveReadiness(
  node: OnopsNode,
  warnings: TopologyWarning[],
  knownRefs: string[] | null = null,
): Readiness {
  // Each reason with the status it accounts for (none: it informs only).
  const found: { status?: ReadinessStatus; text: string; info?: boolean }[] = [];
  const add = (status: ReadinessStatus | undefined, text: string, info = false) => {
    if (!found.some((f) => f.text === text)) found.push({ status, text, info });
  };

  const netops = node.netops;
  const vendor = netops?.vendor ?? "";
  if (!netops || !vendor) {
    if (isUnmanagedKind(node.kind) && isHostKind(node.kind)) {
      add("unconfigured", "Unmanaged — drawn only, with no OS to operate. Pick an OS only if it is a managed device.", true);
    } else if (isUnmanagedKind(node.kind)) {
      add("unconfigured", "Unmanaged — it joins everything linked to it. Pick an OS only if it is a managed device.", true);
    } else {
      add("unconfigured", "No vendor selected — open the inspector to configure.");
    }
  } else if (netops.simulated) {
    add("simulated", "Simulated — the Simulator answers its commands, so no address or credential is needed.");
  } else if (!isAutomatable(vendor)) {
    // Not a problem to fix: the OS can't be automated yet, so there is
    // nothing to connect to (the backend's diagram_only info says the same).
    add("diagram_only", "Diagram only — commands can't be run on this OS yet.");
  } else {
    const credential = netops.credential_ref?.trim();
    if (effectiveTransport(netops) === "console") {
      // No management IP needed, and the credential is optional (the console
      // may not ask for a login); the backend flags it as info.
      if (!netops.console_host?.trim() || !netops.console_port) {
        add("missing_console", "Missing console host or port — commands cannot connect.");
      }
      if (!credential && consoleLoginRequired(vendor)) {
        add("missing_credential", "No credential — this OS always asks for a login on the console. Pick one below.");
      } else if (!credential && !CONSOLE_ONLY_VENDORS.includes(vendor)) {
        add("console_no_credential", "No credential — fine if the console needs no login, otherwise pick one below.");
      }
    } else if (CONSOLE_ONLY_VENDORS.includes(vendor)) {
      add("missing_console", "This OS has no SSH server — set Connect via to Console.");
    } else {
      if (!netops.mgmt_ip?.trim()) add("missing_ip", "Missing management IP — commands cannot connect.");
      if (!credential) add("missing_credential", "No credential selected — pick one below.");
    }
  }

  if (hasDanglingCredential(node, knownRefs)) {
    add("missing_credential", danglingCredentialMessage(netops!.credential_ref!));
  }

  // The backend's warnings about this Device that the checks above can't
  // make: those that span Devices (a duplicate name) or need its tables.
  for (const w of warnings) {
    if (w.node_id !== node.id && !(w.node_name && w.node_name === node.name)) continue;
    if (LOCAL_CODES.has(w.code)) continue;
    add(STATUS_FROM_CODE[w.code], withoutNodeName(w.message, node.name));
  }

  // Worst first, so the first reason explains the pill.
  const rank = (s?: ReadinessStatus) => (s ? STATUS_PRIORITY.indexOf(s) : STATUS_PRIORITY.length);
  found.sort((a, b) => rank(a.status) - rank(b.status));
  const status = found.reduce<ReadinessStatus>((worst, f) => (f.status ? pickWorst(worst, f.status) : worst), "ready");
  const reasons = found.map((f) => f.text);
  const issues = found.filter((f) => !f.info && !NOT_ISSUES.includes(f.status)).map((f) => f.text);
  if (reasons.length === 0) reasons.push("Ready — vendor and credentials configured.");

  const operable =
    status === "ready" ||
    status === "simulated" ||
    status === "invalid_mgmt_port" ||
    status === "console_no_credential";

  return { status, reasons, issues, operable };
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
