import { describe, expect, it, vi } from "vitest";
import type { ChatSessionRecord } from "../types/api";

const stored: ChatSessionRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Old thread",
  topologyPath: "C:/lab.onops",
  createdAt: 1,
  updatedAt: 1,
  messages: [{ role: "user", content: "hi", timestamp: 1 }],
};

let release!: () => void;
const list = vi.fn(
  () => new Promise<ChatSessionRecord[]>((resolve) => (release = () => resolve([stored]))),
);
vi.stubGlobal("window", {
  api: { chats: { list }, harness: { getDefault: async () => "pi", setDefault: async () => {} } },
});

const { harnessOf, useChatSessions } = await import("./chatSessionStore");

describe("chatSessionStore.hydrate", () => {
  it("loads once and keeps a chat created while loading, so its harness can change", async () => {
    const store = useChatSessions.getState();
    // React StrictMode mounts twice in dev: two hydrate() calls.
    const a = store.hydrate();
    const b = store.hydrate();
    expect(list).toHaveBeenCalledTimes(1);

    release();
    await a;
    // App creates the startup chat as soon as the first load finishes...
    const id = useChatSessions.getState().newSessionForPath(null);
    // ...and the second hydrate() must not wipe it out.
    await b;
    await useChatSessions.getState().hydrate();
    expect(list).toHaveBeenCalledTimes(1);

    const s = useChatSessions.getState();
    expect(s.sessions.map((x) => x.id)).toEqual([stored.id, id]);
    expect(harnessOf(s.sessions.find((x) => x.id === id))).toBe("pi");

    s.setHarness(id, "claude");
    expect(harnessOf(useChatSessions.getState().sessions.find((x) => x.id === id))).toBe("claude");
  });
});

const system = { role: "system", content: "You are…", timestamp: 0 };
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const reply = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 };

describe("chat session store", () => {
  it("never keeps the agent's system message in a saved chat", async () => {
    const store = useChatSessions.getState();
    const id = store.newSessionForPath(null);
    const updated = store.updateSessionMessages(id, [system, user("hi"), reply]);
    expect(updated?.messages).toEqual([user("hi"), reply]);
    // A fresh agent's transcript is only its system message: still an empty chat.
    expect(store.updateSessionMessages(id, [system])?.messages).toEqual([]);
    await store.applyCompaction(id, [system, user("summary")], { input: 0, output: 0, cost: 0 });
    expect(useChatSessions.getState().sessions.find((s) => s.id === id)?.messages).toEqual([user("summary")]);
  });
});
