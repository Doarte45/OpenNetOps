import { useEffect, useRef, useState } from "react";
import type { ImageContent } from "@earendil-works/pi-ai";
import { isAcceptedImage, MAX_ATTACHMENTS, MAX_FILE_BYTES, prepareImage } from "./imageAttachments";

/** An image waiting in the composer tray. */
export interface Attachment {
  id: number;
  image: ImageContent;
}

/** The composer's image tray: images attached to the next message, plus
 *  `preparing` (images still being downscaled, so Send waits for them) and a
 *  notice explaining any that were refused. */
export function useAttachments(model: { id: string; name: string; vision: boolean }) {
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [preparing, setPreparing] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const nextId = useRef(0);

  // A notice like "X can't read images" is stale once the model changes.
  useEffect(() => {
    setNotice(null);
  }, [model.id]);

  /** Validate, downscale and queue images from the picker, a paste or a drop. */
  async function add(files: File[]) {
    if (files.length === 0) return;
    setNotice(null);
    if (!model.vision) {
      setNotice(`${model.name} can't read images. Pick a vision model from the model chip (/model).`);
      return;
    }
    const problems: string[] = [];
    const accepted = files.filter(isAcceptedImage);
    if (accepted.length < files.length) {
      problems.push("Only PNG, JPEG, WebP and GIF images can be attached.");
    }
    const small = accepted.filter((f) => f.size <= MAX_FILE_BYTES);
    if (small.length < accepted.length) {
      problems.push(`Images must be under ${MAX_FILE_BYTES / (1024 * 1024)} MB.`);
    }
    const room = Math.max(0, MAX_ATTACHMENTS - attachments.length - preparing);
    const batch = small.slice(0, room);
    if (batch.length < small.length) {
      problems.push(`Up to ${MAX_ATTACHMENTS} images per message.`);
    }
    if (batch.length > 0) {
      setPreparing((n) => n + batch.length);
      const results = await Promise.allSettled(batch.map(prepareImage));
      setPreparing((n) => n - batch.length);
      const ready: Attachment[] = [];
      for (const r of results) {
        if (r.status === "fulfilled") ready.push({ id: nextId.current++, image: r.value });
      }
      if (ready.length < batch.length) problems.push("Some images couldn't be read.");
      setAttachments((a) => [...a, ...ready].slice(0, MAX_ATTACHMENTS));
    }
    if (problems.length > 0) setNotice(problems.join(" "));
  }

  function remove(id: number) {
    setAttachments((a) => a.filter((x) => x.id !== id));
    setNotice(null);
  }

  /** Empty the tray, returning its images (for the message being sent). */
  function take(): ImageContent[] {
    const images = attachments.map((a) => a.image);
    setAttachments([]);
    setNotice(null);
    return images;
  }

  /** Put images back at the front of the tray. */
  function restore(images: ImageContent[]) {
    setAttachments((a) =>
      [...images.map((image) => ({ id: nextId.current++, image })), ...a].slice(0, MAX_ATTACHMENTS),
    );
  }

  return { attachments, preparing, notice, add, remove, take, restore };
}
