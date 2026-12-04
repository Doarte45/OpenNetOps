import { useMemo } from "react";
import { useTopology } from "./topologyStore";
import { useBackendWarnings } from "./backendWarnings";
import type { TopologyWarning } from "../lib/sidecar";
import { useCredentialRefs } from "./credentialRefsStore";
import { danglingCredentialMessage, hasDanglingCredential } from "./readiness";

/** Sidecar warnings plus what only the app knows: credentials assigned to a
 *  device that the unlocked vault doesn't have. Subscribes to `structureVersion`
 *  so pure x/y canvas drags never recompute warnings. */
export function useAllWarnings(): TopologyWarning[] {
  const warnings = useBackendWarnings((s) => s.warnings);
  const structureVersion = useTopology((s) => s.structureVersion);
  const known = useCredentialRefs((s) => s.known);
  return useMemo(() => {
    void structureVersion;
    const nodes = useTopology.getState().nodes;
    const extra: TopologyWarning[] = nodes
      .filter((n) => hasDanglingCredential(n, known))
      .map((n) => ({
        severity: "warning" as const,
        code: "unknown_credential",
        message: `${n.name}: ${danglingCredentialMessage(n.netops!.credential_ref!)}`,
        node_id: n.id,
        node_name: n.name,
        field: "credential_ref",
      }));
    return extra.length ? [...warnings, ...extra] : warnings;
  }, [warnings, structureVersion, known]);
}

/** Errors + warnings (info excluded) for the activity-bar badge, and
 *  whether any are errors (which turns the badge red). */
export function useIssueCount(): { count: number; hasErrors: boolean } {
  const warnings = useAllWarnings();
  return useMemo(() => {
    let count = 0;
    let hasErrors = false;
    for (const w of warnings) {
      if (w.severity === "error") hasErrors = true;
      if (w.severity === "error" || w.severity === "warning") count++;
    }
    return { count, hasErrors };
  }, [warnings]);
}
