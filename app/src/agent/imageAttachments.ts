import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";

/** Image types the composer accepts — the set every vision model on
 *  OpenRouter takes. */
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
/** Images per message. Every turn resends the whole history, images
 *  included, so this keeps requests (and chats) from ballooning. */
export const MAX_ATTACHMENTS = 4;
/** Checked before decoding, so a huge file can't stall the renderer. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Longest edge after downscaling. Providers shrink larger images to about
 *  this anyway, so sending more only costs bandwidth and storage. */
export const MAX_EDGE = 1568;
/** PNG output above this falls back to JPEG. */
const MAX_PNG_BYTES = 1.5 * 1024 * 1024;
const JPEG_QUALITY = 0.85;

export function isAcceptedImage(file: { type: string }): boolean {
  return ACCEPTED_IMAGE_TYPES.includes(file.type);
}

/** Scale (width, height) down so the longest edge is at most `maxEdge`,
 *  keeping the aspect ratio. Smaller images are returned unchanged. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Every file in a paste/drop payload or file-input selection. */
export function filesFrom(list: DataTransferItemList | FileList): File[] {
  const out: File[] = [];
  for (const entry of Array.from(list as ArrayLike<DataTransferItem | File>)) {
    const file = "kind" in entry ? (entry.kind === "file" ? entry.getAsFile() : null) : entry;
    if (file) out.push(file);
  }
  return out;
}

async function encode(
  bitmap: ImageBitmap,
  size: { width: number; height: number },
  type: "image/png" | "image/jpeg",
): Promise<Blob> {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable");
  // JPEG has no alpha; without a fill, transparent pixels turn black.
  if (type === "image/jpeg") {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, size.width, size.height);
  }
  ctx.drawImage(bitmap, 0, 0, size.width, size.height);
  return canvas.convertToBlob(type === "image/jpeg" ? { type, quality: JPEG_QUALITY } : { type });
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read the image"));
    reader.readAsDataURL(blob);
  });
}

/** Decode, downscale to MAX_EDGE and re-encode an image for the model. PNG
 *  (and GIF, first frame) sources stay PNG so screenshots of CLI text stay
 *  crisp, unless that comes out too large; everything else becomes JPEG. */
export async function prepareImage(file: Blob): Promise<ImageContent> {
  const bitmap = await createImageBitmap(file);
  try {
    const size = fitWithin(bitmap.width, bitmap.height, MAX_EDGE);
    let blob: Blob | null = null;
    let mimeType = "image/png";
    if (file.type === "image/png" || file.type === "image/gif") {
      const png = await encode(bitmap, size, "image/png");
      if (png.size <= MAX_PNG_BYTES) blob = png;
    }
    if (!blob) {
      blob = await encode(bitmap, size, "image/jpeg");
      mimeType = "image/jpeg";
    }
    return { type: "image", mimeType, data: await toBase64(blob) };
  } finally {
    bitmap.close();
  }
}

/** The user turn for a prompt. Built by hand rather than via
 *  `agent.prompt(text, images)`, which always adds a text block — an empty
 *  one for image-only messages, which some providers reject. */
export function buildUserMessage(text: string, images: ImageContent[]): UserMessage {
  const content: (TextContent | ImageContent)[] = text
    ? [{ type: "text", text }, ...images]
    : [...images];
  return { role: "user", content, timestamp: Date.now() };
}

export function isImageBlock(block: unknown): block is ImageContent {
  return (
    !!block &&
    typeof block === "object" &&
    (block as { type?: unknown }).type === "image" &&
    typeof (block as { data?: unknown }).data === "string"
  );
}

/** `data:` URL for rendering an image block in an <img>. */
export function imageSrc(block: ImageContent): string {
  return `data:${block.mimeType};base64,${block.data}`;
}
