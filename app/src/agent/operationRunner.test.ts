import { describe, expect, it } from "vitest";
import type { Batch, BatchResult } from "../lib/sidecar";
import { realDeviceTargets } from "./operationRunner";
import { fakeRunner, ok, type FakeRunnerOptions } from "./fakeRunner";

const DEVICES = [
  { name: "sim1", vendor: "vyos", simulated: true },
  { name: "sim2", vendor: "vpcs", simulated: true },
  { name: "r1", vendor: "vyos" },
  { name: "win1", vendor: "windows" },
  { name: "vsim", vendor: "vyos", simulated: true },
];

const fakes = (over: FakeRunnerOptions = {}) =>
  fakeRunner({ devices: DEVICES, doc: { filePath: "/labs/a.onops", loadSeq: 1 }, ...over });

const show = (device: string): Batch => ({ device, mode: "show", commands: ["show version"] });
const config = (device: string): Batch => ({ device, mode: "config", commands: ["set system host-name x"] });
const op = (batches: Batch[]) => ({ source: "agent" as const, request: "do it", batches });

describe("Approval", () => {
  it("runs a show-only Operation without asking", async () => {
    const { runner, calls } = fakes();
    const out = await runner.run(op([show("sim1")]));
    expect(calls.approvals).toBe(0);
    expect(out.status).toBe("ok");
    expect(out.record?.approval).toBe("not_required");
  });

  it("asks for a config Batch and runs it once approved", async () => {
    const { runner, calls } = fakes();
    const out = await runner.run(op([config("sim1")]));
    expect(calls.approvals).toBe(1);
    expect(calls.executed).toHaveLength(1);
    expect(out.status).toBe("ok");
    expect(out.record?.approval).toBe("approved");
  });

  it("records a rejection and runs nothing", async () => {
    const { runner, calls } = fakes({ requestApproval: async () => "reject" });
    const out = await runner.run(op([show("sim2"), config("sim1")]));
    expect(calls.executed).toHaveLength(0);
    expect(calls.status).toHaveLength(0);
    expect(out.status).toBe("rejected");
    expect(out.record).toMatchObject({ status: "rejected", approval: "rejected", batches: null, devices: ["sim2", "sim1"] });
  });
});

describe("diagram-only OS", () => {
  it("refuses the whole Operation before any prompt, and records nothing", async () => {
    const { runner, calls } = fakes();
    const out = await runner.run(op([config("r1"), show("WIN1")]));
    expect(out.status).toBe("declined");
    expect(out.text).toContain("WIN1");
    expect(calls.unlocks).toHaveLength(0);
    expect(calls.approvals).toBe(0);
    expect(calls.executed).toHaveLength(0);
    expect(out.record).toBeUndefined();
  });
});

describe("Vault", () => {
  it("doesn't ask when only Simulated devices are targeted", async () => {
    const { runner, calls } = fakes();
    await runner.run(op([show("sim1"), show("SIM2")]));
    expect(calls.unlocks).toHaveLength(0);
  });

  it("asks when a real device is targeted and the Vault is locked", async () => {
    const { runner, calls } = fakes();
    await runner.run({ ...op([show("sim1"), show("r1")]), unlockContext: (t) => `needs ${t.join(",")}` });
    expect(calls.unlocks).toEqual(["needs r1"]);
    expect(calls.executed).toHaveLength(2);
  });

  it("treats an unknown device as real", async () => {
    const { runner, calls } = fakes();
    await runner.run(op([show("ghost")]));
    expect(calls.unlocks).toHaveLength(1);
  });

  it("doesn't ask when the Vault is already unlocked", async () => {
    const { runner, calls } = fakes({ isVaultUnlocked: () => true });
    await runner.run(op([show("r1")]));
    expect(calls.unlocks).toHaveLength(0);
    expect(calls.executed).toHaveLength(1);
  });

  it("runs and records nothing when the unlock is declined", async () => {
    const { runner, calls } = fakes({ requestUnlock: async () => false });
    const out = await runner.run(op([config("r1")]));
    expect(out.status).toBe("declined");
    expect(out.record).toBeUndefined();
    expect(calls.approvals).toBe(0);
    expect(calls.executed).toHaveLength(0);
    expect(calls.records).toHaveLength(0);
  });

  it("never runs an Operation aborted while the unlock prompt was up", async () => {
    const controller = new AbortController();
    const { runner, calls } = fakes({
      requestUnlock: async () => {
        controller.abort();
        return true;
      },
    });
    const out = await runner.run({ ...op([show("r1")]), signal: controller.signal });
    expect(out.status).toBe("declined");
    expect(calls.executed).toHaveLength(0);
  });
});

describe("results", () => {
  it("issues one sidecar call per Batch", async () => {
    const { runner, calls } = fakes();
    await runner.run(op([show("sim1"), show("sim2")]));
    expect(calls.executed).toEqual([[show("sim1")], [show("sim2")]]);
  });

  it("derives partial and failed from the Batch results", async () => {
    const failing = (names: string[]) => (b: Batch) =>
      names.includes(b.device) ? { ...ok(b), ok: false, error: "boom" } : ok(b);
    const partial = await fakes({ answer: failing(["sim1"]) }).runner.run(op([show("sim1"), show("sim2")]));
    expect(partial.status).toBe("partial");
    expect(partial.record?.status).toBe("partial");
    const failed = await fakes({ answer: failing(["sim1", "sim2"]) }).runner.run(op([show("sim1"), show("sim2")]));
    expect(failed.status).toBe("failed");
  });

  it("turns a sidecar throw into a failed outcome instead of throwing", async () => {
    const { runner, calls } = fakes({
      answer: () => {
        throw new Error("sidecar down");
      },
    });
    const out = await runner.run(op([show("sim1")]));
    expect(out.status).toBe("failed");
    expect(out.error).toBe("sidecar down");
    expect(out.text).toBe("sidecar down");
    expect(out.record).toMatchObject({ status: "failed", batches: null, error: "sidecar down" });
    expect(calls.status).toEqual([["sim1", "running"], ["sim1", "failed"]]);
  });

  it("keeps the other results when only one sidecar call throws", async () => {
    const { runner } = fakes({
      answer: (b) => {
        if (b.device === "sim1") throw new Error("lost");
        return ok(b);
      },
    });
    const out = await runner.run(op([show("sim1"), show("sim2")]));
    expect(out.status).toBe("partial");
    expect(out.error).toBeUndefined();
    expect(out.batches[0]).toMatchObject({ device: "sim1", ok: false, error: "lost" });
    expect(out.batches[1].ok).toBe(true);
  });

  it("formats the results as transcript text", async () => {
    const { runner } = fakes();
    const out = await runner.run(op([show("sim1")]));
    expect(out.text).toContain("== sim1 [show] OK ==");
  });

  it("reports each Batch as it finishes, with its index", async () => {
    let releaseFirst!: () => void;
    const first = new Promise<void>((r) => (releaseFirst = r));
    const { runner } = fakes({
      answer: async (b) => {
        if (b.device === "sim1") await first;
        return ok(b);
      },
    });
    const seen: [string, number][] = [];
    const run = runner.run({
      ...op([show("sim1"), show("sim2")]),
      onBatch: (r, i) => {
        seen.push([r.device, i]);
        if (r.device === "sim2") releaseFirst();
      },
    });
    await run;
    expect(seen).toEqual([["sim2", 1], ["sim1", 0]]);
  });

  it("applies the redact hook before reporting, recording and returning", async () => {
    const { runner, calls } = fakes({ answer: (b) => ok(b, "key secret123") });
    const reported: BatchResult[] = [];
    const out = await runner.run({
      ...op([show("sim1")]),
      redact: (r) => ({ ...r, results: r.results.map((c) => ({ ...c, output: c.output.replace("secret123", "****") })) }),
      onBatch: (r) => reported.push(r),
    });
    expect(reported[0].results[0].output).toBe("key ****");
    expect(out.batches[0].results[0].output).toBe("key ****");
    expect(calls.records[0].batches![0].results[0].output).toBe("key ****");
  });
});

describe("document changes during a run", () => {
  it("writes no device status once another document was opened", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = fakes({
      answer: async (b) => {
        await gate;
        return ok(b);
      },
    });
    const { loadSeq } = f.doc;
    const run = f.runner.run(op([show("sim1")]));
    await expect.poll(() => f.calls.executed.length).toBe(1);
    f.doc.loadSeq = 2;
    f.doc.filePath = "/labs/b.onops";
    release();
    await run;
    expect(f.calls.status).toEqual([["sim1", "running"]]);
    // Still audited, against the document it ran on.
    expect(f.calls.records[0]).toMatchObject({ topologyPath: "/labs/a.onops", loadSeq });
  });

  it("records against the path the document was saved to during the run", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const f = fakes({
      answer: async (b) => {
        await gate;
        return ok(b);
      },
    });
    f.doc.filePath = null;
    const run = f.runner.run(op([show("sim1")]));
    await expect.poll(() => f.calls.executed.length).toBe(1);
    f.doc.filePath = "/labs/saved.onops"; // Ctrl+S mid-run: same loadSeq
    release();
    await run;
    expect(f.calls.records[0].topologyPath).toBe("/labs/saved.onops");
  });
});

describe("onStart", () => {
  it("runs after the gates and can back out by aborting", async () => {
    const controller = new AbortController();
    const order: string[] = [];
    const { runner, calls } = fakes({
      requestApproval: async () => {
        order.push("approval");
        return "approve";
      },
    });
    const out = await runner.run({
      ...op([config("sim1")]),
      signal: controller.signal,
      onStart: () => {
        order.push("start");
        controller.abort();
      },
    });
    expect(order).toEqual(["approval", "start"]);
    expect(out.status).toBe("declined");
    expect(calls.executed).toHaveLength(0);
    expect(calls.records).toHaveLength(0);
  });
});

describe("realDeviceTargets", () => {
  it("returns only the non-Simulated devices, deduplicated, case-insensitively", () => {
    const batches = [{ device: "SIM1" }, { device: "r1" }, { device: "r1" }, { device: "ghost" }];
    expect(realDeviceTargets(batches, DEVICES)).toEqual(["r1", "ghost"]);
    expect(realDeviceTargets([{ device: "sim1" }, { device: "sim2" }], DEVICES)).toEqual([]);
    expect(realDeviceTargets([{ device: "VSIM" }], DEVICES)).toEqual([]);
  });
});

describe("Simulated devices", () => {
  it("store a committed configuration on the Node, under its canonical name", async () => {
    const saved: [string, string[]][] = [];
    const { runner } = fakes({
      answer: (b) => ({ ...ok(b), device: "vsim", sim_config: ["set system host-name 'x'"] }),
      saveSimConfig: (d, c) => saved.push([d, c]),
    });
    await runner.run(op([config("VSIM")]));
    expect(saved).toEqual([["vsim", ["set system host-name 'x'"]]]);
  });

  it("show the path of the last probe in a Batch", async () => {
    const shown: string[] = [];
    const path = (destination: string) => ({
      source: "vsim", destination, command: "ping", reverse: null,
      forward: { hops: [], outcome: "reached" as const, at: "x", outside: null },
    });
    const { runner } = fakes({
      answer: (b) => ({
        ...ok(b),
        results: [
          { command: "ping 1", output: "", truncated: false, duration_ms: 1, sim_path: path("10.0.0.1") },
          { command: "show ip route", output: "", truncated: false, duration_ms: 1 },
          { command: "ping 2", output: "", truncated: false, duration_ms: 1, sim_path: path("10.0.0.2") },
        ],
      }),
      showSimPath: (p) => shown.push(p.destination),
    });
    await runner.run(op([show("vsim")]));
    expect(shown).toEqual(["10.0.0.2"]);
  });

  it("don't store a configuration into a document opened since the run started", async () => {
    const saved: string[] = [];
    const { runner, doc } = fakes({
      answer: (b) => {
        doc.loadSeq += 1;
        return { ...ok(b), sim_config: ["set system host-name 'x'"] };
      },
      saveSimConfig: (d) => saved.push(d),
    });
    await runner.run(op([config("vsim")]));
    expect(saved).toEqual([]);
  });
});
