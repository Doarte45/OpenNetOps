import { describe, expect, it } from "vitest";
import { conversationOf, isSystemMessage, withSystemOf } from "./transcript";

const system = { role: "system", content: "You are…", timestamp: 0 };
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const reply = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 2 };

describe("transcript", () => {
  it("tells system messages apart", () => {
    expect(isSystemMessage(system)).toBe(true);
    expect(isSystemMessage(user("hi"))).toBe(false);
    expect(isSystemMessage(null)).toBe(false);
  });

  it("drops system messages from the conversation", () => {
    expect(conversationOf([system, user("hi"), reply])).toEqual([user("hi"), reply]);
    const plain = [user("hi")];
    expect(conversationOf(plain)).toEqual(plain);
    expect(conversationOf(plain)).not.toBe(plain);
  });

  it("puts a saved chat behind the agent's current system message", () => {
    // A chat saved before pi 1.x has no system message at all.
    const saved = [user("hi"), reply];
    expect(withSystemOf([system], saved)).toEqual([system, ...saved]);
  });

  it("never ends up with two system prompts", () => {
    const stale = { ...system, content: "old prompt" };
    expect(withSystemOf([system, user("x")], [stale, user("hi")])).toEqual([system, user("hi")]);
  });

  it("leaves a transcript without a system message as just the conversation", () => {
    expect(withSystemOf([user("x")], [user("hi")])).toEqual([user("hi")]);
  });
});

describe("chat session store", () => {
  it("never keeps the agent's system message in a saved chat", async () => {
    const { useChatSessions } = await import("./chatSessionStore");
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
