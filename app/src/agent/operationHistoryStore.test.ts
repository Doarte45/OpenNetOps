import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordOperation, recordsForTopology, recordTerminalSession, useOperationHistory } from "./operationHistoryStore";

const save = vi.fn(async () => {});
const saveMany = vi.fn(async (_records: unknown[]) => {});

beforeEach(() => {
  save.mockClear();
  saveMany.mockClear();
  vi.stubGlobal("window", { api: { operations: { save, saveMany } } });
  useOperationHistory.setState({ records: [], savedDocs: {} });
});
afterEach(() => vi.unstubAllGlobals());

const operation = (request: string, loadSeq: number, topologyPath: string | null = null) =>
  recordOperation({
    source: "agent",
    request,
    topologyPath,
    loadSeq,
    startedAt: loadSeq,
    durationMs: 1,
    approval: "not_required",
    devices: ["R1"],
    batches: [],
  });
const terminal = (device: string, loadSeq: number) =>
  recordTerminalSession({ device, topologyPath: null, loadSeq, startedAt: 0, endedAt: 1, transcript: "", changed: false });
const shown = (path: string | null, loadSeq: number) =>
  recordsForTopology(useOperationHistory.getState().records, path, loadSeq).map((r) => r.request);

describe("records of unsaved Topologies", () => {
  it("are shown only in the Topology they were made in", () => {
    operation("first", 1);
    terminal("R1", 1);
    operation("second", 2);
    expect(shown(null, 1)).toEqual(["first", "Terminal session on R1"]);
    expect(shown(null, 2)).toEqual(["second"]);
    expect(shown(null, 3)).toEqual([]);
  });

  it("are bound only when their own Topology is saved, and none are lost", async () => {
    operation("first", 1);
    operation("second", 2);
    await useOperationHistory.getState().bindUnsaved(2, "/labs/b.onops");
    expect(shown("/labs/b.onops", 2)).toEqual(["second"]);
    expect(shown(null, 1)).toEqual(["first"]);
    expect(saveMany).toHaveBeenCalledOnce();
    const [stored] = saveMany.mock.calls[0];
    expect(stored).toMatchObject([{ request: "second", topologyPath: "/labs/b.onops" }]);
    expect(stored[0]).not.toHaveProperty("unsavedDoc");
  });

  it("follow their Topology's file when they finish after it was saved and left", async () => {
    await useOperationHistory.getState().bindUnsaved(1, "/labs/a.onops");
    operation("late", 1);
    expect(shown("/labs/a.onops", 5)).toEqual(["late"]);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ request: "late", topologyPath: "/labs/a.onops" }));
  });
});
