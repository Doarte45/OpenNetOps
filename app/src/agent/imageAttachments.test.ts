import { describe, expect, it } from "vitest";
import {
  buildUserMessage,
  fitWithin,
  imageSrc,
  isAcceptedImage,
  isImageBlock,
  MAX_EDGE,
} from "./imageAttachments";

const image = { type: "image" as const, data: "AAAA", mimeType: "image/png" };

describe("fitWithin", () => {
  it("leaves images within the limit alone", () => {
    expect(fitWithin(800, 600, MAX_EDGE)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(MAX_EDGE, 10, MAX_EDGE)).toEqual({ width: MAX_EDGE, height: 10 });
  });

  it("scales the longest edge down to the limit, keeping the aspect ratio", () => {
    expect(fitWithin(3840, 2160, 1568)).toEqual({ width: 1568, height: 882 });
    expect(fitWithin(1000, 4000, 1568)).toEqual({ width: 392, height: 1568 });
  });

  it("never rounds a side down to zero", () => {
    expect(fitWithin(10_000, 1, 1568)).toEqual({ width: 1568, height: 1 });
  });
});

describe("isAcceptedImage", () => {
  it("accepts PNG, JPEG, WebP and GIF only", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp", "image/gif"]) {
      expect(isAcceptedImage({ type })).toBe(true);
    }
    for (const type of ["image/svg+xml", "image/bmp", "application/pdf", ""]) {
      expect(isAcceptedImage({ type })).toBe(false);
    }
  });
});

describe("buildUserMessage", () => {
  it("puts the text first, then the images", () => {
    expect(buildUserMessage("what is this?", [image, image]).content).toEqual([
      { type: "text", text: "what is this?" },
      image,
      image,
    ]);
  });

  it("omits the text block for image-only messages", () => {
    const m = buildUserMessage("", [image]);
    expect(m).toMatchObject({ role: "user", content: [image] });
    expect(typeof m.timestamp).toBe("number");
  });
});

describe("image block helpers", () => {
  it("recognises only image blocks that carry data", () => {
    expect(isImageBlock(image)).toBe(true);
    expect(isImageBlock({ type: "image", ref: "x.png" })).toBe(false);
    expect(isImageBlock({ type: "text", text: "hi" })).toBe(false);
    expect(isImageBlock(null)).toBe(false);
  });

  it("builds a data URL", () => {
    expect(imageSrc(image)).toBe("data:image/png;base64,AAAA");
  });
});
