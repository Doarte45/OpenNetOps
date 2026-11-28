import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSidecarAnnounce } from "./sidecarAnnounce";
import {
  ApprovedVaultPaths,
  isUsableVaultPath,
  unlockVault,
  vaultPathStore,
  type SidecarControl,
} from "./vaultPaths";

let dir: string;
let storePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "vaultpaths-"));
  storePath = join(dir, "vault.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const approvedFor = (platform = "linux") => new ApprovedVaultPaths(vaultPathStore(storePath), platform);

describe("isUsableVaultPath", () => {
  it("accepts absolute local paths", () => {
    expect(isUsableVaultPath("/home/u/creds.enc", "linux")).toBe(true);
    expect(isUsableVaultPath("C:\\Users\\u\\creds.enc", "win32")).toBe(true);
    expect(isUsableVaultPath("d:/vault/creds.enc", "win32")).toBe(true);
  });

  it("refuses network, relative and malformed paths", () => {
    for (const p of [
      "\\\\attacker\\share\\creds.enc",
      "//attacker/share/creds.enc",
      "\\\\?\\UNC\\attacker\\share\\x",
      "creds.enc",
      "./creds.enc",
      "\\creds.enc",
      "C:creds.enc",
      "",
    ]) {
      expect(isUsableVaultPath(p, "win32"), p).toBe(false);
    }
    expect(isUsableVaultPath("//attacker/share/x", "linux")).toBe(false);
    expect(isUsableVaultPath("relative/creds.enc", "linux")).toBe(false);
    expect(isUsableVaultPath("/tmp/a\0b", "linux")).toBe(false);
    expect(isUsableVaultPath(42, "linux")).toBe(false);
    expect(isUsableVaultPath(null, "linux")).toBe(false);
  });
});

describe("ApprovedVaultPaths", () => {
  it("approves only paths it was given", async () => {
    const a = approvedFor();
    expect(await a.isApproved("/home/u/creds.enc")).toBe(false);
    expect(a.approve("/home/u/creds.enc")).toBe(true);
    expect(await a.isApproved("/home/u/creds.enc")).toBe(true);
    expect(await a.isApproved("/home/u/other.enc")).toBe(false);
  });

  it("never approves a network path, even from the dialog", async () => {
    const a = approvedFor("win32");
    expect(a.approve("\\\\attacker\\share\\creds.enc")).toBe(false);
    expect(await a.isApproved("\\\\attacker\\share\\creds.enc")).toBe(false);
  });

  it("compares Windows paths case-insensitively", async () => {
    const a = approvedFor("win32");
    a.approve("C:\\Users\\U\\creds.enc");
    expect(await a.isApproved("c:\\users\\u\\CREDS.enc")).toBe(true);
  });

  it("remembers an approved path across restarts, and approves it then", async () => {
    const first = approvedFor();
    first.approve("/home/u/creds.enc");
    await first.remember("/home/u/creds.enc");
    expect(JSON.parse(readFileSync(storePath, "utf-8"))).toEqual({ path: "/home/u/creds.enc" });

    const next = approvedFor();
    expect(await next.remembered()).toBe("/home/u/creds.enc");
    expect(await next.isApproved("/home/u/creds.enc")).toBe(true);
  });

  it("won't remember a path that wasn't approved", async () => {
    const a = approvedFor();
    await a.remember("/etc/shadow");
    expect(await a.remembered()).toBeNull();
  });

  it("ignores a remembered path that isn't usable (edited file)", async () => {
    writeFileSync(storePath, JSON.stringify({ path: "//attacker/share/creds.enc" }));
    const a = approvedFor();
    expect(await a.remembered()).toBeNull();
    expect(await a.isApproved("//attacker/share/creds.enc")).toBe(false);
  });

  it("treats a corrupt vault.json as nothing remembered", async () => {
    writeFileSync(storePath, "{nope");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await approvedFor().remembered()).toBeNull();
    warn.mockRestore();
  });
});

describe("unlockVault", () => {
  const control = async (): Promise<SidecarControl> => ({ port: 4321, controlToken: "ctl" });
  const ok = (body: unknown, status = 200) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status }));

  it("refuses a path the user didn't pick, without calling the sidecar", async () => {
    const fetchImpl = ok({ refs: [] });
    const r = await unlockVault(
      approvedFor(),
      control,
      { path: "/etc/passwd", password: "pw", createIfMissing: true },
      fetchImpl,
    );
    expect(r).toEqual({ ok: false, error: expect.stringContaining("Browse") });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends an approved path with the control token and remembers it", async () => {
    const a = approvedFor();
    a.approve("/home/u/creds.enc");
    const fetchImpl = ok({ refs: ["lab", 3] });
    const r = await unlockVault(
      a,
      control,
      { path: "/home/u/creds.enc", password: "pw", createIfMissing: true },
      fetchImpl,
    );
    expect(r).toEqual({ ok: true, refs: ["lab"] });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4321/creds/unlock");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ctl");
    expect(JSON.parse(init.body as string)).toEqual({
      path: "/home/u/creds.enc",
      password: "pw",
      create_if_missing: true,
    });
    expect(await approvedFor().remembered()).toBe("/home/u/creds.enc");
  });

  it("passes the sidecar's error through and doesn't remember the path", async () => {
    const a = approvedFor();
    a.approve("/home/u/creds.enc");
    const r = await unlockVault(
      a,
      control,
      { path: "/home/u/creds.enc", password: "wrong", createIfMissing: false },
      ok({ detail: "wrong master password" }, 400),
    );
    expect(r).toEqual({ ok: false, error: "wrong master password" });
    expect(await approvedFor().remembered()).toBeNull();
  });

  it("rejects a missing password and non-string paths", async () => {
    const a = approvedFor();
    a.approve("/home/u/creds.enc");
    const fetchImpl = ok({ refs: [] });
    expect((await unlockVault(a, control, { path: "/home/u/creds.enc", password: "", createIfMissing: false }, fetchImpl)).ok).toBe(false);
    expect((await unlockVault(a, control, { path: ["/home/u/creds.enc"], password: "pw", createIfMissing: false }, fetchImpl)).ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a sidecar that isn't running", async () => {
    const a = approvedFor();
    a.approve("/home/u/creds.enc");
    const r = await unlockVault(
      a,
      async () => {
        throw new Error("exited");
      },
      { path: "/home/u/creds.enc", password: "pw", createIfMissing: false },
      ok({ refs: [] }),
    );
    expect(r).toEqual({ ok: false, error: expect.stringContaining("exited") });
  });
});

describe("parseSidecarAnnounce", () => {
  it("keeps the control token out of the info handed to the renderer", () => {
    const a = parseSidecarAnnounce(
      JSON.stringify({ port: 5000, token: "session", control_token: "ctl", extra: 1 }),
    );
    expect(a).toEqual({ info: { port: 5000, token: "session" }, controlToken: "ctl" });
  });

  it("ignores lines that aren't the announce", () => {
    expect(parseSidecarAnnounce("INFO: starting")).toBeNull();
    expect(parseSidecarAnnounce("null")).toBeNull();
    expect(parseSidecarAnnounce(JSON.stringify({ port: "1", token: "t" }))).toBeNull();
  });
});
