import { describe, expect, it } from "vitest";
import type { OnopsNode } from "./topologyStore";
import { deriveReadiness } from "./readiness";

const node = (netops: OnopsNode["netops"]): OnopsNode => ({
  id: "x",
  name: "X",
  kind: "router",
  node_type: "qemu",
  x: 0,
  y: 0,
  netops,
});
/** Reached through a (GNS3) console at h:5000. */
const consoleNode = (vendor: string, credential_ref?: string) =>
  node({ vendor, mgmt_ip: "", transport: "console", console_host: "h", console_port: 5000, credential_ref });

describe("diagram-only OS", () => {
  it("is informational, not a problem to fix, and not operable", () => {
    const warning = { severity: "info", code: "diagram_only", message: "X: diagram only.", node_name: "X" } as never;
    const r = deriveReadiness(node({ vendor: "windows", mgmt_ip: "" }), [warning]);
    expect(r).toMatchObject({ status: "diagram_only", operable: false });
    expect(r.reasons).toHaveLength(1);
  });
});

describe("Simulated device", () => {
  it("is operable with no address or credential", () => {
    const r = deriveReadiness(node({ vendor: "vyos", mgmt_ip: "", simulated: true }), []);
    expect(r).toMatchObject({ status: "simulated", operable: true });
  });

  it("is refused for an OS the Simulator can't stand in for", () => {
    const warning = { severity: "error", code: "simulation_unsupported", message: "X: no.", node_name: "X" } as never;
    const r = deriveReadiness(node({ vendor: "cisco_ios", mgmt_ip: "", simulated: true }), [warning]);
    expect(r).toMatchObject({ status: "unsupported_vendor", operable: false });
  });
});

describe("unmanaged switch", () => {
  it("explains itself instead of asking for an OS", () => {
    const r = deriveReadiness({ ...node(undefined), kind: "switch" }, []);
    expect(r.reasons[0]).toMatch(/^Unmanaged/);
  });
});

describe("console readiness", () => {
  it("needs no management IP, and a missing credential is soft where the console may have no login", () => {
    const r = deriveReadiness(consoleNode("cisco_ios"), []);
    expect(r.status).toBe("console_no_credential");
    expect(r.operable).toBe(true);
  });

  it("requires a credential for an OS whose console always asks for a login", () => {
    const r = deriveReadiness(consoleNode("vyos"), [
      { severity: "warning", code: "missing_credential", message: "R: vyos consoles always ask for a login; assign a credential.", node_name: "X" } as never,
    ]);
    expect(r.status).toBe("missing_credential");
    expect(r.operable).toBe(false);
    expect(r.reasons).toHaveLength(1);
  });

  it("is ready with a credential, and VPCS needs none", () => {
    expect(deriveReadiness(consoleNode("vyos", "lab"), []).status).toBe("ready");
    expect(deriveReadiness(consoleNode("vpcs"), []).status).toBe("ready");
  });

  it("flags a missing console address", () => {
    const r = deriveReadiness(node({ vendor: "vpcs", mgmt_ip: "", transport: "console" }), []);
    expect(r.status).toBe("missing_console");
    expect(r.operable).toBe(false);
  });

  it("still requires an IP and credential over SSH", () => {
    expect(deriveReadiness(node({ vendor: "vyos", mgmt_ip: "" }), []).status).toBe("missing_credential");
  });
});

describe("credential names the vault doesn't have", () => {
  it("can't be judged while the vault is locked", () => {
    expect(deriveReadiness(consoleNode("vyos", "lab"), [], null).status).toBe("ready");
  });

  it("are flagged once it's unlocked", () => {
    const r = deriveReadiness(consoleNode("vyos", "lab"), [], ["other"]);
    expect(r.status).toBe("missing_credential");
    expect(r.reasons[0]).toMatch(/"lab" isn't in the vault/);
    expect(deriveReadiness(consoleNode("vyos", "lab"), [], ["lab"]).status).toBe("ready");
  });
});
