import { describe, expect, it } from "vitest";
import { useChatSessions } from "./chatSessionStore";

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
