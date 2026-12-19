import { beforeAll, describe, expect, it, vi } from "vitest";
import recorded from "./devices.json";
import { DEMO_PORT, installFakeSidecar, type Recording } from "./fakeSidecar";

const recordings = recorded as Recording[];
const ORIGIN = `http://127.0.0.1:${DEMO_PORT}`;
const post = (path: string, body: unknown) =>
  window.fetch(`${ORIGIN}${path}`, { method: "POST", body: JSON.stringify(body) });

const ping = { batches: [{ device: "PC1", mode: "show", commands: ["ping 10.3.0.10"] }] };
const recordedPing = (fixed: boolean) =>
  recordings.find((r) => r.path === "/execute" && r.fixed === fixed && JSON.stringify(r.request) === JSON.stringify(ping))!
    .response;

describe("the demo's fake sidecar", () => {
  beforeAll(() => {
    vi.stubGlobal("window", { fetch: () => Promise.reject(new Error("not the sidecar")) });
    installFakeSidecar();
  });

  it("answers the fix's ping as fixed right after its commit, with no Topology sent", async () => {
    expect(await (await post("/execute", ping)).json()).toEqual(recordedPing(false));
    const fix = recordings.find((r) => r.path === "/execute" && r.request && JSON.stringify(r.request).includes('"config"'))!;
    expect(await (await post("/execute", fix.request)).json()).toEqual(fix.response);
    expect(await (await post("/execute", ping)).json()).toEqual(recordedPing(true));
  });

  it("stops streaming a reply when the reader cancels it (Stop)", async () => {
    const res = await post("/v1/chat/completions", {
      stream: true,
      tools: [{}],
      messages: [{ role: "user", content: "What devices do I have?" }],
    });
    const reader = res.body!.getReader();
    await reader.cancel();
    // The stream's timers run on after the cancel; an enqueue then would throw.
    await new Promise((r) => setTimeout(r, 900));
  });
});
