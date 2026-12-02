import { describe, expect, it } from "vitest";
import type { OnopsNode } from "./topologyStore";
import type { TopologyWarning } from "../lib/sidecar";
import { currentWarnings, useBackendWarnings } from "./backendWarnings";

const router = (netops: OnopsNode["netops"], id = "r1", name = "R1"): OnopsNode => ({
  id,
  name,
  kind: "router",
  node_type: "qemu",
  x: 0,
  y: 0,
  netops,
});
const warning = (node_id: string, node_name: string): TopologyWarning => ({
  severity: "error",
  code: "missing_credential",
  message: `${node_name}: real devices require a credential reference.`,
  node_id,
  node_name,
});

describe("currentWarnings", () => {
  const real = router({ vendor: "vyos", mgmt_ip: "" });
  const other = router({ vendor: "vyos", mgmt_ip: "" }, "r2", "R2");
  useBackendWarnings.getState().setWarnings([warning("r1", "R1"), warning("r2", "R2")], [real, other]);
  const state = () => useBackendWarnings.getState();

  it("keeps a Device's warnings while it is as they saw it", () => {
    expect(currentWarnings(real, state())).toHaveLength(2);
  });

  it("drops them once it has changed, until the next reply, and keeps the others'", () => {
    const simulated = router({ vendor: "vyos", mgmt_ip: "", simulated: true });
    expect(currentWarnings(simulated, state())).toEqual([warning("r2", "R2")]);
  });

  it("drops warnings about a Device the reply never saw", () => {
    expect(currentWarnings(router({ vendor: "vyos", mgmt_ip: "" }, "r3", "R1"), state())).toEqual([warning("r2", "R2")]);
  });
});
