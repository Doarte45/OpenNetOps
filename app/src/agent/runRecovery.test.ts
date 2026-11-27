import { describe, expect, it, vi } from "vitest";
import {
  describeRunError,
  isErrorReply,
  isOverflowReply,
  runErrorNotice,
  runWithOverflowRecovery,
  type RecoveryCompaction,
} from "./runRecovery";

const OVERFLOW = "400: {\"error\":{\"message\":\"This endpoint's maximum context length is 1000 tokens.\",\"code\":400}}";
const errorReply = (errorMessage: string) => ({ role: "assistant", content: [], stopReason: "error", errorMessage });
const okReply = { role: "assistant", content: [{ type: "text", text: "ok" }], stopReason: "stop" };
const user = { role: "user", content: [{ type: "text", text: "hi" }] };

describe("isErrorReply / isOverflowReply", () => {
  it("tells provider errors from Stop and success", () => {
    expect(isErrorReply(errorReply("boom"))).toBe(true);
    expect(isErrorReply({ ...okReply, stopReason: "aborted" })).toBe(false);
    expect(isErrorReply(okReply)).toBe(false);
    expect(isErrorReply(user)).toBe(false);
  });

  it("recognizes an overflow by its error text only", () => {
    expect(isOverflowReply(errorReply(OVERFLOW))).toBe(true);
    expect(isOverflowReply(errorReply("503: {\"detail\":\"key not set\"}"))).toBe(false);
    // Rate limits that mention tokens aren't overflows.
    expect(isOverflowReply(errorReply("429 rate limit: too many tokens per minute"))).toBe(false);
    // A huge successful reply is not taken for a silent overflow.
    expect(isOverflowReply({ ...okReply, usage: { input: 10_000_000, cacheRead: 0, output: 1 } })).toBe(false);
    // Old saved chats: an error reply without a message.
    expect(isOverflowReply({ role: "assistant", stopReason: "error" })).toBe(false);
  });
});

describe("describeRunError", () => {
  it("pulls the message out of a JSON body", () => {
    expect(describeRunError(errorReply('503: {"detail":"Key not set."}'))).toBe("Key not set. (HTTP 503)");
    expect(describeRunError(errorReply('503 {"detail":"Key not set."}'))).toBe("Key not set. (HTTP 503)");
    expect(describeRunError(errorReply(OVERFLOW))).toBe(
      "This endpoint's maximum context length is 1000 tokens. (HTTP 400)",
    );
    expect(describeRunError(errorReply('{"message":"Bad"}'))).toBe("Bad");
    expect(describeRunError(errorReply('{"error":"Nope"}'))).toBe("Nope");
  });

  it("keeps plain text and falls back when there's nothing", () => {
    expect(describeRunError(errorReply("Connection error.: connect ECONNREFUSED"))).toBe(
      "Connection error.: connect ECONNREFUSED",
    );
    expect(describeRunError(errorReply("400: {not json}"))).toBe("400: {not json}");
    expect(describeRunError(errorReply('500: {"other":1}'))).toBe('500: {"other":1}');
    expect(describeRunError({})).toBe("No details were given.");
  });
});

describe("runErrorNotice", () => {
  it("explains error replies and says nothing otherwise", () => {
    expect(runErrorNotice(errorReply(OVERFLOW))).toEqual({
      title: "The conversation is too long for this model.",
      text: "This endpoint's maximum context length is 1000 tokens. (HTTP 400)",
    });
    expect(runErrorNotice(errorReply('503: {"detail":"Key not set."}'))).toEqual({
      title: "The model request failed.",
      text: "Key not set. (HTTP 503)",
    });
    // A user Stop, a normal reply and other messages show nothing.
    expect(runErrorNotice({ ...okReply, stopReason: "aborted" })).toBeNull();
    expect(runErrorNotice(okReply)).toBeNull();
    expect(runErrorNotice(user)).toBeNull();
  });

  it("copes with error replies from old saved chats", () => {
    // Saved before errorMessage existed, or with a non-string one.
    expect(runErrorNotice({ role: "assistant", content: [], stopReason: "error" })).toEqual({
      title: "The model request failed.",
      text: "No details were given.",
    });
    expect(runErrorNotice({ role: "assistant", stopReason: "error", errorMessage: 42 })?.text).toBe(
      "No details were given.",
    );
  });
});

/** A fake agent whose runs append the next scripted reply. */
function fake(script: unknown[], compactions: RecoveryCompaction[] = []) {
  const messages: unknown[] = [{ role: "system" }, user];
  let queued = 0;
  let stopped = false;
  const runs: string[] = [];
  const compacted: unknown[][] = [];
  const step = async (kind: string) => {
    runs.push(kind);
    messages.push(script.shift());
  };
  const ctl = {
    messages: () => messages,
    compact: vi.fn(async (transcript: unknown[]) => {
      compacted.push(transcript);
      const outcome = compactions.shift() ?? "compacted";
      if (outcome === "compacted") messages.splice(0, messages.length, ...transcript);
      return outcome;
    }),
    continueRun: async () => {
      if (queued > 0) queued--;
      await step("continue");
    },
    hasQueuedMessages: () => queued > 0,
    stopped: () => stopped,
  };
  return {
    ctl,
    messages,
    runs,
    compacted,
    queue: (n: number) => (queued = n),
    stop: () => (stopped = true),
    start: () => step("prompt"),
  };
}

describe("runWithOverflowRecovery", () => {
  it("ends done on a normal reply", async () => {
    const f = fake([okReply]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "done" });
    expect(f.ctl.compact).not.toHaveBeenCalled();
  });

  it("compacts without the failed reply and continues once", async () => {
    const f = fake([errorReply(OVERFLOW), okReply]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "done" });
    expect(f.compacted).toEqual([[{ role: "system" }, user]]);
    expect(f.runs).toEqual(["prompt", "continue"]);
    expect(f.messages).toEqual([{ role: "system" }, user, okReply]);
  });

  it("gives up when compaction changes nothing", async () => {
    const f = fake([errorReply(OVERFLOW), okReply], ["unchanged"]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "error", overflow: true });
    expect(f.runs).toEqual(["prompt"]);
    expect(isOverflowReply(f.messages.at(-1))).toBe(true);
  });

  it("retries only once", async () => {
    const f = fake([errorReply(OVERFLOW), errorReply(OVERFLOW), okReply]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "error", overflow: true });
    expect(f.ctl.compact).toHaveBeenCalledTimes(1);
    expect(f.runs).toEqual(["prompt", "continue"]);
  });

  it("stops when Stop ends the compaction", async () => {
    const f = fake([errorReply(OVERFLOW), okReply], ["stopped"]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "stopped" });
    expect(f.runs).toEqual(["prompt"]);
  });

  it("doesn't continue when Stop came in as the compaction finished", async () => {
    const f = fake([errorReply(OVERFLOW), okReply]);
    f.ctl.compact.mockImplementationOnce(async () => {
      f.stop();
      return "compacted";
    });
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "stopped" });
    expect(f.runs).toEqual(["prompt"]);
  });

  it("doesn't retry a non-overflow error", async () => {
    const f = fake([errorReply('503: {"detail":"x"}'), okReply]);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "error", overflow: false });
    expect(f.ctl.compact).not.toHaveBeenCalled();
  });

  it("still sends queued messages after a non-overflow error", async () => {
    const f = fake([errorReply('503: {"detail":"x"}'), okReply]);
    f.queue(1);
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "done" });
    expect(f.runs).toEqual(["prompt", "continue"]);
  });

  it("does nothing more after Stop", async () => {
    const f = fake([{ ...okReply, stopReason: "aborted" }, okReply]);
    f.queue(1);
    f.stop();
    expect(await runWithOverflowRecovery(f.start, f.ctl)).toEqual({ kind: "stopped" });
    expect(f.runs).toEqual(["prompt"]);
  });
});
