import { describe, expect, it } from "vitest";
import {
  collectImageRefs,
  dehydrateMessages,
  inflateMessages,
  isImageRef,
  MISSING_IMAGE_TEXT,
  refForImage,
} from "./chatImages";

const PNG = Buffer.from("fake png bytes").toString("base64");
const JPG = Buffer.from("fake jpeg bytes").toString("base64");

/** In-memory stand-in for the chat-images directory. */
function memoryStore() {
  const files = new Map<string, string>();
  return {
    files,
    put: (data: string, mimeType: string) => {
      const ref = refForImage(Buffer.from(data, "base64"), mimeType);
      files.set(ref, data);
      return ref;
    },
    get: (ref: string) => files.get(ref) ?? null,
  };
}

const userTurn = (...content: unknown[]) => ({ role: "user", content, timestamp: 1 });

describe("refForImage", () => {
  it("names files by content hash plus an extension for the type", () => {
    const bytes = Buffer.from("x");
    const ref = refForImage(bytes, "image/jpeg");
    expect(ref).toMatch(/^[0-9a-f]{64}\.jpg$/);
    expect(refForImage(Buffer.from("x"), "image/jpeg")).toBe(ref);
    expect(refForImage(Buffer.from("y"), "image/jpeg")).not.toBe(ref);
    expect(isImageRef(refForImage(bytes, "image/bmp"))).toBe(true);
  });
});

describe("isImageRef", () => {
  it("rejects anything that could escape the image directory", () => {
    expect(isImageRef(`${"a".repeat(64)}.png`)).toBe(true);
    expect(isImageRef("../../chats.json")).toBe(false);
    expect(isImageRef(`../${"a".repeat(64)}.png`)).toBe(false);
    expect(isImageRef(`${"a".repeat(64)}.exe`)).toBe(false);
    expect(isImageRef(42)).toBe(false);
  });
});

describe("dehydrateMessages / inflateMessages", () => {
  it("round-trips images through the store, leaving other blocks alone", () => {
    const store = memoryStore();
    const messages = [
      userTurn({ type: "text", text: "what is this?" }, { type: "image", data: PNG, mimeType: "image/png" }),
      { role: "assistant", content: [{ type: "text", text: "a router" }] },
      { role: "toolResult", toolName: "x", content: [{ type: "image", data: JPG, mimeType: "image/jpeg" }] },
    ];
    const stored = dehydrateMessages(messages, store.put);

    expect(JSON.stringify(stored)).not.toContain(PNG);
    expect(stored[0]).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "what is this?" }, { type: "image", mimeType: "image/png" }],
    });
    expect(stored[1]).toBe(messages[1]);
    expect(store.files.size).toBe(2);

    expect(inflateMessages(stored, store.get)).toEqual(messages);
  });

  it("does not mutate the renderer's messages", () => {
    const store = memoryStore();
    const messages = [userTurn({ type: "image", data: PNG, mimeType: "image/png" })];
    const before = JSON.stringify(messages);
    dehydrateMessages(messages, store.put);
    expect(JSON.stringify(messages)).toBe(before);
  });

  it("gives the same image the same ref", () => {
    const store = memoryStore();
    const image = { type: "image", data: PNG, mimeType: "image/png" };
    const stored = dehydrateMessages([userTurn(image), userTurn(image)], store.put) as any[];
    expect(stored[0].content[0].ref).toBe(stored[1].content[0].ref);
    expect(store.files.size).toBe(1);
  });

  it("passes blocks that already hold a ref through", () => {
    const block = { type: "image", mimeType: "image/png", ref: `${"b".repeat(64)}.png` };
    const messages = [userTurn(block)];
    const stored = dehydrateMessages(messages, () => {
      throw new Error("should not store");
    });
    expect(stored).toEqual(messages);
  });

  it("replaces a missing file or an invalid ref with placeholder text", () => {
    const messages = [
      userTurn(
        { type: "image", mimeType: "image/png", ref: `${"c".repeat(64)}.png` },
        { type: "image", mimeType: "image/png", ref: "../../secret.png" },
      ),
    ];
    const seen: string[] = [];
    const inflated = inflateMessages(messages, (ref) => {
      seen.push(ref);
      return null;
    }) as any[];
    expect(inflated[0].content).toEqual([
      { type: "text", text: MISSING_IMAGE_TEXT },
      { type: "text", text: MISSING_IMAGE_TEXT },
    ]);
    // The traversal ref never reaches the file reader.
    expect(seen).toEqual([`${"c".repeat(64)}.png`]);
  });
});

describe("collectImageRefs", () => {
  it("gathers valid refs from user and tool-result messages across sessions", () => {
    const a = `${"a".repeat(64)}.png`;
    const b = `${"b".repeat(64)}.jpg`;
    const refs = collectImageRefs([
      { messages: [userTurn({ type: "text", text: "hi" }, { type: "image", ref: a })] },
      {
        messages: [
          { role: "toolResult", content: [{ type: "image", ref: b }] },
          userTurn({ type: "image", ref: "../evil.png" }),
          "junk",
        ],
      },
    ]);
    expect([...refs].sort()).toEqual([a, b]);
  });
});
