import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useTopology } from "../editor/topologyStore";
import { useRuntimeStatus } from "../agent/runtimeStatusStore";
import { recordOperation, useOperationHistory } from "../agent/operationHistoryStore";
import { createOperationRunner } from "../agent/operationRunner";
import { useGns3 } from "../gns3/gns3Store";
import { resetStateCheck, runStateCheck, useStateCheck, writeSummary } from "./stateCheckStore";
import { IOS_COMMANDS } from "./ios";
import { VYOS_COMMANDS } from "./vyos";

function doc(name: string) {
  return {
    name,
    topology: {
      nodes: [
        {
          id: `${name}-r1`,
          name: "R1",
          kind: "router",
          node_type: "qemu",
          x: 0,
          y: 0,
          netops: { vendor: "vyos", mgmt_ip: "10.0.0.1", credential_ref: "" },
        },
      ],
      links: [],
    },
  };
}

/** A sidecar whose execute() waits until released. */
function gatedSidecar() {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const sidecar = {
    async execute(batches: { device: string; commands: string[] }[]) {
      calls += 1;
      await gate;
      return {
        batches: batches.map((b) => ({
          device: b.device,
          mode: "show",
          ok: true,
          error: null,
          results: b.commands.map((command) => ({ command, output: "", duration_ms: 1 })),
        })),
      };
    },
  };
  return { sidecar: sidecar as any, release, calls: () => calls };
}

/** The Operation runner wired to the app's real stores, as App.tsx does. */
const opts = (sidecar: unknown) => ({
  sidecar: sidecar as any,
  runner: createOperationRunner({
    sidecar: sidecar as any,
    requestApproval: async () => "approve",
    requestUnlock: async () => true,
    isVaultUnlocked: () => true,
    getDevices: () => [],
    getDocument: () => {
      const { filePath, loadSeq } = useTopology.getState();
      return { filePath, loadSeq };
    },
    setRuntimeStatus: (d, s) => useRuntimeStatus.getState().setStatus(d, s),
    recordOperation,
  }),
  summarize: false,
});

/** Operations main was asked to save (window.api.operations.save). */
let saved: unknown[] = [];

beforeEach(() => {
  saved = [];
  (globalThis as any).window = { api: { operations: { save: async (r: unknown) => saved.push(r) } } };
  useTopology.getState().loadFromJSON(doc("A"), null);
  resetStateCheck();
  useStateCheck.setState({ running: false });
  useRuntimeStatus.getState().clearAll();
  useOperationHistory.setState({ records: [] });
  useGns3.setState({ live: false });
});
afterEach(() => {
  delete (globalThis as any).window;
});

describe("runStateCheck and Save", () => {
  it("records the run against the path the topology was saved to meanwhile", async () => {
    const s = gatedSidecar();
    const run = runStateCheck(opts(s.sidecar));
    await expect.poll(() => s.calls()).toBe(1);
    useTopology.getState().setFilePath("/labs/a.onops"); // Ctrl+S mid-run
    s.release();
    expect(await run).not.toBeNull();
    expect(useOperationHistory.getState().records[0].topologyPath).toBe("/labs/a.onops");
    expect(saved).toHaveLength(1);
  });
});

describe("runStateCheck redaction", () => {
  it("masks OSPF keys before the results are recorded", async () => {
    const sidecar = {
      async execute(batches: { device: string; commands: string[] }[]) {
        return {
          batches: batches.map((b) => ({
            device: b.device,
            mode: "show",
            ok: true,
            error: null,
            results: b.commands.map((command) => ({
              command,
              output: command === VYOS_COMMANDS.config ? "set protocols ospf area 0 authentication md5-key 'LabKey'" : "",
              duration_ms: 1,
            })),
          })),
        };
      },
    };
    expect(await runStateCheck(opts(sidecar))).not.toBeNull();
    const recorded = JSON.stringify(useOperationHistory.getState().records[0].batches);
    expect(recorded).not.toContain("LabKey");
    expect(recorded).toContain("md5-key '****'");
  });
});

describe("runStateCheck across a topology switch", () => {
  it("drops the results of a run whose document was replaced mid-flight", async () => {
    useTopology.getState().loadFromJSON(doc("A"), "/labs/a.onops");
    const s = gatedSidecar();
    const run = runStateCheck(opts(s.sidecar));
    await expect.poll(() => s.calls()).toBe(1);
    expect(useStateCheck.getState().running).toBe(true);

    // Open another document while the commands are in flight (App resets the
    // store on every load).
    useTopology.getState().loadFromJSON(doc("B"), null);
    resetStateCheck();
    useRuntimeStatus.getState().clearAll();

    s.release();
    expect(await run).toBeNull();
    const st = useStateCheck.getState();
    expect(st.running).toBe(false);
    expect(st.snapshot).toBeNull();
    expect(st.progress).toEqual({});
    expect(useRuntimeStatus.getState().byName).toEqual({});
    // The commands did reach the devices: audited against the document they
    // ran on, not the one open now.
    const records = useOperationHistory.getState().records;
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ source: "state_check", topologyPath: "/labs/a.onops" });
  });

  it("starts a fresh run on the new document instead of joining the stale one", async () => {
    const stale = gatedSidecar();
    const first = runStateCheck(opts(stale.sidecar));
    await expect.poll(() => stale.calls()).toBe(1);

    useTopology.getState().loadFromJSON(doc("B"), null);
    resetStateCheck();

    const fresh = gatedSidecar();
    const second = runStateCheck(opts(fresh.sidecar));
    expect(second).not.toBe(first);
    await expect.poll(() => fresh.calls()).toBe(1);

    // The stale run finishing must not clear the new run's `running` flag.
    stale.release();
    expect(await first).toBeNull();
    expect(useStateCheck.getState().running).toBe(true);

    fresh.release();
    const snap = await second;
    expect(snap).not.toBeNull();
    expect(useStateCheck.getState().running).toBe(false);
    // Both runs are audited (the stale one against its own document).
    expect(useOperationHistory.getState().records.map((r) => r.source)).toEqual(["state_check", "state_check"]);
  });

  it("joins a run already going on the same document", async () => {
    const s = gatedSidecar();
    const a = runStateCheck(opts(s.sidecar));
    const b = runStateCheck(opts(s.sidecar));
    expect(b).toBe(a);
    s.release();
    expect(await a).not.toBeNull();
  });
});

describe("runStateCheck per vendor", () => {
  it("runs each router's own commands and skips a vendor it can't check", async () => {
    const node = (id: string, vendor: string) => ({
      id,
      name: id.toUpperCase(),
      kind: "router",
      node_type: "qemu",
      x: 0,
      y: 0,
      netops: { vendor, mgmt_ip: "", credential_ref: "" },
    });
    useTopology.getState().loadFromJSON(
      {
        name: "mixed",
        topology: {
          nodes: [
            node("r1", "vyos"),
            node("r2", "cisco_ios"),
            node("r3", "juniper_junos"),
          ],
          links: [],
        },
      },
      null,
    );
    const sent: Record<string, string[]> = {};
    const sidecar = {
      async execute(batches: { device: string; commands: string[] }[]) {
        for (const b of batches) sent[b.device] = b.commands;
        return {
          batches: batches.map((b) => ({
            device: b.device,
            mode: "show",
            ok: true,
            error: null,
            results: b.commands.map((command) => ({
              command,
              output:
                command === IOS_COMMANDS.ospf
                  ? ' Routing Process "ospf 1" with ID 2.2.2.2\n'
                  : "",
              duration_ms: 1,
            })),
          })),
        };
      },
    };
    const snap = await runStateCheck(opts(sidecar));
    expect(sent.R1).toContain(VYOS_COMMANDS.config);
    expect(sent.R2).toEqual(Object.values(IOS_COMMANDS));
    expect(sent.R3).toBeUndefined();
    // Only VyOS has secrets to mask; IOS output is kept as it came.
    const recorded = useOperationHistory.getState().records[0].batches as { device: string; results: { output: string }[] }[];
    expect(recorded.find((x) => x.device === "R2")?.results.map((r) => r.output)).toContain(
      ' Routing Process "ospf 1" with ID 2.2.2.2\n',
    );
    const r2 = snap?.devices.r2;
    expect(r2?.status === "ok" && r2.facts.ospf?.routerId).toBe("2.2.2.2");
    expect(snap?.devices.r3).toMatchObject({
      status: "skipped",
      reason:
        "No state check for juniper_junos yet (VyOS and Cisco IOS only for now)",
    });
  });
});

describe("writeSummary", () => {
  it("writes the summary through a CLI harness, not OpenRouter", async () => {
    const asked: unknown[] = [];
    const win = globalThis as unknown as { window: { api: Record<string, unknown> } };
    win.window.api.claude = {
      complete: async (req: unknown) => {
        asked.push(req);
        return { text: "All good.", usage: { input: 0, output: 0, cost: 0 } };
      },
    };
    const s = gatedSidecar();
    s.release();
    const snap = await runStateCheck(opts(s.sidecar));
    await writeSummary(s.sidecar, snap!, { harness: "claude", id: "sonnet" });
    expect(asked).toHaveLength(1);
    expect(useStateCheck.getState().summary).toEqual({ status: "ready", text: "All good." });
  });
});
