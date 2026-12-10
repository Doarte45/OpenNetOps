import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/opennetops-test", getVersion: () => "0.0.0" },
  shell: { openExternal: () => {} },
}));

const { parseClaudeAuth, parseCodexAuth } = await import("./harnessAuth");

describe("parseClaudeAuth", () => {
  it("names the login method, plan and account when signed in", () => {
    const stdout = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro", email: "a@b.c" });
    expect(parseClaudeAuth({ code: 0, stdout, stderr: "" })).toEqual({
      state: "signedIn",
      detail: "claude.ai · pro · a@b.c",
    });
  });

  it("says how to sign in when signed out, whatever the exit code", () => {
    const stdout = JSON.stringify({ loggedIn: false });
    expect(parseClaudeAuth({ code: 1, stdout, stderr: "" }).state).toBe("signedOut");
  });

  it("reports output it can't read, and a CLI that didn't run", () => {
    expect(parseClaudeAuth({ code: 2, stdout: "", stderr: "unknown command auth" })).toEqual({
      state: "error",
      detail: "unknown command auth",
    });
    expect(parseClaudeAuth({ code: null, stdout: "", stderr: "", spawnError: "timed out after 20s" })).toEqual({
      state: "error",
      detail: "claude auth status didn't run: timed out after 20s",
    });
  });
});

describe("parseCodexAuth", () => {
  it("is signed in when `codex login status` exits 0", () => {
    expect(parseCodexAuth({ code: 0, stdout: "", stderr: "Logged in using ChatGPT\n" })).toEqual({
      state: "signedIn",
      detail: "Logged in using ChatGPT",
    });
  });

  it("is signed out on a non-zero exit, with how to sign in", () => {
    const auth = parseCodexAuth({ code: 1, stdout: "Not logged in\n", stderr: "" });
    expect(auth.state).toBe("signedOut");
    expect(auth.detail).toMatch(/^Not logged in\. Run `codex login`/);
  });
});
