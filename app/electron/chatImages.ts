import { createHash } from "node:crypto";

// Chat images are kept out of chats.json, which is rewritten in full on every
// save: each image's bytes live in userData/chat-images/<sha256>.<ext> and the
// persisted message keeps only { type: "image", mimeType, ref }. Content
// addressing makes a re-save of the same image a no-op. These helpers are
// pure; main.ts supplies the file I/O.

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const REF_PATTERN = /^[0-9a-f]{64}\.(png|jpg|webp|gif)$/;

/** Stands in for an image whose file is gone, so pi never sends an image
 *  block without data. */
export const MISSING_IMAGE_TEXT = "(image no longer available)";

type Block = Record<string, unknown>;

/** Whether `v` is a ref we'd have written. Also the path-traversal guard for
 *  refs read back from a (possibly hand-edited) chats.json. */
export function isImageRef(v: unknown): v is string {
  return typeof v === "string" && REF_PATTERN.test(v);
}

/** File name for an image: its content hash plus an extension for its type. */
export function refForImage(bytes: Uint8Array, mimeType: string): string {
  const hash = createHash("sha256").update(bytes).digest("hex");
  return `${hash}.${EXT_BY_MIME[mimeType] ?? "png"}`;
}

function imageBlocks(messages: unknown[]): Block[] {
  const out: Block[] = [];
  for (const m of messages) {
    const content = m && typeof m === "object" ? (m as { content?: unknown }).content : null;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (b && typeof b === "object" && (b as Block).type === "image") out.push(b as Block);
    }
  }
  return out;
}

/** Map every image block, copying only the messages that change. */
function mapImageBlocks(messages: unknown[], fn: (block: Block) => Block): unknown[] {
  return messages.map((m) => {
    if (!m || typeof m !== "object") return m;
    const content = (m as { content?: unknown }).content;
    if (!Array.isArray(content)) return m;
    let changed = false;
    const next = content.map((b) => {
      if (!b || typeof b !== "object" || (b as Block).type !== "image") return b;
      const mapped = fn(b as Block);
      if (mapped !== b) changed = true;
      return mapped;
    });
    return changed ? { ...m, content: next } : m;
  });
}

function mimeOf(block: Block): string {
  return typeof block.mimeType === "string" ? block.mimeType : "image/png";
}

/** Swap inline image data for refs, storing each image through `put` (which
 *  returns its ref). Blocks that already hold a ref pass through. */
export function dehydrateMessages(
  messages: unknown[],
  put: (data: string, mimeType: string) => string,
): unknown[] {
  return mapImageBlocks(messages, (b) => {
    if (typeof b.data !== "string") return b;
    const mimeType = mimeOf(b);
    return { type: "image", mimeType, ref: put(b.data, mimeType) };
  });
}

/** Swap refs back for inline data read through `get`. A missing file or an
 *  invalid ref becomes MISSING_IMAGE_TEXT. Inline blocks pass through. */
export function inflateMessages(
  messages: unknown[],
  get: (ref: string) => string | null,
): unknown[] {
  return mapImageBlocks(messages, (b) => {
    if (typeof b.data === "string") return b;
    const data = isImageRef(b.ref) ? get(b.ref) : null;
    if (data === null) return { type: "text", text: MISSING_IMAGE_TEXT };
    return { type: "image", mimeType: mimeOf(b), data };
  });
}

/** Every valid image ref in the given sessions — what the image GC keeps. */
export function collectImageRefs(sessions: { messages: unknown[] }[]): Set<string> {
  const refs = new Set<string>();
  for (const s of sessions) {
    for (const b of imageBlocks(s.messages)) {
      if (isImageRef(b.ref)) refs.add(b.ref);
    }
  }
  return refs;
}
