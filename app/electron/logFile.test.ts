import { describe, expect, it } from "vitest";
import { redactSecrets } from "./logFile";

describe("redactSecrets", () => {
  it.each([
    ["an OpenRouter key", "key sk-or-v1-0123456789abcdef0123456789abcdef pushed", "key sk-[redacted] pushed"],
    ["a bearer header", "Authorization: Bearer abc.DEF_123-xyz==", "Authorization: Bearer [redacted]"],
    ["a basic header", "authorization: basic dXNlcjpwYXNz", "authorization: basic [redacted]"],
    [
      "the sidecar announce line",
      '{"port": 8765, "token": "t0k", "control_token": "c0n"}',
      '{"port": 8765, "token": [redacted], "control_token": [redacted]}',
    ],
    ["a password field", "unlock failed password=hunter2, retrying", "unlock failed password=[redacted], retrying"],
  ])("masks %s", (_, input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it("leaves ordinary lines alone", () => {
    const line = '[sidecar] INFO: 127.0.0.1:51514 - "POST /execute HTTP/1.1" 200 OK (tokens used: 1200)';
    expect(redactSecrets(line)).toBe(line);
  });
});
