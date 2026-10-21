import { describe, expect, it } from "vitest";
import type { ChatSession } from "./chatSessionStore";
import { buildInbox, threadDevices, topologyLabel } from "./threads";

const msg = { role: "user", content: [{ type: "text", text: "hi" }] };

function session(id: string, path: string | null, updatedAt: number, extra: Partial<ChatSession> = {}): ChatSession {
  return { id, title: id, topologyPath: path, createdAt: 0, updatedAt, messages: [msg], ...extra };
}

function runCommands(batches: { device: string; mode: string }[]) {
  return {
    role: "assistant",
    content: [
      { type: "toolCall", name: "run_commands", arguments: { batches: batches.map((b) => ({ ...b, commands: [] })) } },
    ],
  };
}

describe("topologyLabel", () => {
  it("strips directories and the .onops extension", () => {
    expect(topologyLabel("C:\\labs\\Core DC.onops")).toBe("Core DC");
    expect(topologyLabel("/home/me/edge.ONOPS")).toBe("edge");
    expect(topologyLabel(null)).toBe("Unsaved project");
  });
});

describe("buildInbox", () => {
  it("puts the current topology first, then groups by latest activity", () => {
    const inbox = buildInbox(
      [session("a", "/x.onops", 10), session("b", "/y.onops", 50), session("c", "/cur.onops", 1)],
      "/cur.onops",
      null,
    );
    expect(inbox.groups.map((g) => g.label)).toEqual(["cur", "y", "x"]);
    expect(inbox.groups[0].current).toBe(true);
  });

  it("separates settled threads, most recently settled first", () => {
    const inbox = buildInbox(
      [
        session("open", "/x.onops", 5),
        session("old", "/x.onops", 9, { status: "settled", settledAt: 100 }),
        session("new", "/y.onops", 1, { status: "settled", settledAt: 200 }),
      ],
      "/x.onops",
      null,
    );
    expect(inbox.groups[0].threads.map((t) => t.id)).toEqual(["open"]);
    expect(inbox.settled.map((t) => t.id)).toEqual(["new", "old"]);
  });

  it("hides empty placeholders except the active thread", () => {
    const inbox = buildInbox(
      [session("empty", "/x.onops", 9, { messages: [] }), session("fresh", "/x.onops", 8, { messages: [] })],
      "/x.onops",
      "fresh",
    );
    expect(inbox.groups[0].threads.map((t) => t.id)).toEqual(["fresh"]);
  });

  it("always lists the current topology, even with no threads", () => {
    const inbox = buildInbox([session("a", "/x.onops", 1)], null, null);
    expect(inbox.groups[0]).toMatchObject({ topologyPath: null, current: true, threads: [] });
  });
});

describe("threadDevices", () => {
  it("collects run_commands devices, with config taking precedence", () => {
    const devices = threadDevices([
      msg,
      runCommands([{ device: "R1", mode: "show" }, { device: "R2", mode: "show" }]),
      runCommands([{ device: "R1", mode: "config" }]),
      runCommands([{ device: "R1", mode: "show" }]),
    ]);
    expect(devices).toEqual({ R1: "config", R2: "show" });
  });

  it("ignores other tools and malformed calls", () => {
    expect(
      threadDevices([
        { role: "assistant", content: [{ type: "toolCall", name: "update_node", arguments: { name: "R1" } }] },
        { role: "assistant", content: [{ type: "toolCall", name: "run_commands", arguments: null }] },
        null,
      ]),
    ).toEqual({});
  });
});
