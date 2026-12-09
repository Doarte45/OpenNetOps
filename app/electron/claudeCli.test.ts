import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const userData = mkdtempSync(join(tmpdir(), "onops-cli-"));
vi.mock("electron", () => ({ app: { getPath: () => userData } }));

const { claudeCli, resolveNpmShim } = await import("./claudeCli");
const { status: claudeCliStatus, pathToStore, writeConfiguredPath } = claudeCli;

const exe = process.platform === "win32" ? "claude.exe" : "claude";

/** A directory holding a stand-in `claude` that prints `output`. It's a
 *  shell script, so the tests that run it are skipped on Windows. */
function fakeInstall(output: string): string {
  const dir = mkdtempSync(join(tmpdir(), "onops-bin-"));
  const p = join(dir, exe);
  writeFileSync(p, `#!/bin/sh\necho "${output}"\n`);
  chmodSync(p, 0o755);
  return dir;
}

describe("claudeCliStatus", () => {
  // Restore keys one by one: reassigning process.env would detach it from
  // the real environment, which os.homedir() reads.
  const saved = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    npm_config_prefix: process.env.npm_config_prefix,
    NPM_CONFIG_PREFIX: process.env.NPM_CONFIG_PREFIX,
  };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  let emptyHome: string;

  beforeEach(async () => {
    emptyHome = mkdtempSync(join(tmpdir(), "onops-home-"));
    process.env.HOME = emptyHome;
    process.env.USERPROFILE = emptyHome;
    // npm's default global prefix is %APPDATA%\npm: keep the real one out.
    process.env.APPDATA = emptyHome;
    delete process.env.npm_config_prefix;
    delete process.env.NPM_CONFIG_PREFIX;
    await writeConfiguredPath(null);
  });
  afterEach(() => {
    restore();
    rmSync(emptyHome, { recursive: true, force: true });
  });

  it("reports missing, listing where it looked, when nothing is installed", async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "onops-path-"));
    process.env.PATH = emptyDir;
    const status = await claudeCliStatus(true);
    expect(status.state).toBe("missing");
    if (status.state !== "missing") return;
    expect(status.searched).toContain(join(emptyDir, exe));
    expect(status.searched).toContain(join(emptyHome, ".local", "bin", exe));
  });

  it("reports a configured path that doesn't exist instead of silently auto-detecting", async () => {
    process.env.PATH = "";
    await writeConfiguredPath(join(emptyHome, "nope", exe));
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", source: "configured" });
  });

  it.skipIf(process.platform === "win32")("finds an install on PATH and reads its version", async () => {
    process.env.PATH = `${fakeInstall("2.0.1 (Claude Code)")}:/bin:/usr/bin`;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "ok", version: "2.0.1", source: "path", outdated: true });
  });

  it.skipIf(process.platform === "win32")("rejects an executable that isn't Claude Code", async () => {
    process.env.PATH = `${fakeInstall("something else 1.0")}:/bin:/usr/bin`;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", source: "path" });
  });

  it("finds the native installer's default location when PATH misses it", async () => {
    // A real install, if this machine has one: the default location is under
    // the real home, so point HOME back at it and empty PATH.
    restore();
    const realInstall = join(homedir(), ".local", "bin", exe);
    if (!existsSync(realInstall)) return; // no native install on this machine
    process.env.PATH = process.platform === "win32" ? (process.env.SystemRoot ?? "") : "/bin:/usr/bin";
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "ok", path: realInstall, source: "default" });
  });

  it.skipIf(process.platform !== "win32")("looks for npm's claude.cmd on PATH and in the npm prefix", async () => {
    const emptyDir = mkdtempSync(join(tmpdir(), "onops-path-"));
    process.env.PATH = emptyDir;
    const status = await claudeCliStatus(true);
    expect(status.state).toBe("missing");
    if (status.state !== "missing") return;
    expect(status.searched).toContain(join(emptyDir, "claude.cmd"));
    expect(status.searched).toContain(join(emptyHome, "npm", "claude.cmd"));
  });

  it.skipIf(process.platform !== "win32")("reports an npm shim whose target is gone as invalid", async () => {
    const prefix = npmInstall({ binary: "none" });
    process.env.PATH = prefix;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", path: join(prefix, "claude.cmd"), source: "path" });
    if (status.state === "invalid") expect(status.error).toMatch(/doesn't exist/);
  });

  // The fakes below don't run; what matters is which one was picked.
  it.skipIf(process.platform !== "win32")("prefers claude.exe to claude.cmd in the same PATH directory", async () => {
    const prefix = npmInstall({ binary: "native" });
    writeFileSync(join(prefix, "claude.exe"), PE);
    process.env.PATH = prefix;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ path: join(prefix, "claude.exe"), source: "path" });
  });

  it.skipIf(process.platform !== "win32")("prefers the native installer's location to npm's", async () => {
    process.env.PATH = "";
    npmInstall({ binary: "native", prefix: join(emptyHome, "npm") });
    const nativeDir = join(emptyHome, ".local", "bin");
    mkdirSync(nativeDir, { recursive: true });
    writeFileSync(join(nativeDir, "claude.exe"), PE);
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ path: join(nativeDir, "claude.exe"), source: "default" });
  });

  it.skipIf(process.platform !== "win32")("runs the binary an npm shim on PATH launches", async () => {
    const prefix = npmInstall({ binary: "native" });
    process.env.PATH = prefix;
    const status = await claudeCliStatus(true);
    // Resolved past the shim: the error is from running the fake binary.
    expect(status).toMatchObject({
      state: "invalid",
      path: join(prefix, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"),
      source: "path",
    });
  });

  it.skipIf(process.platform !== "win32")("reads the version through an npm shim on PATH", async () => {
    // Hard-link this machine's real claude.exe into a fake npm layout.
    restore();
    const realInstall = join(homedir(), ".local", "bin", "claude.exe");
    if (!existsSync(realInstall)) return; // no native install on this machine
    const prefix = npmInstall({ binary: "none" });
    const target = join(prefix, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    try {
      linkSync(realInstall, target);
    } catch {
      return; // different volume
    }
    process.env.PATH = prefix;
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "ok", path: target, source: "path" });
  });

  it.skipIf(process.platform !== "win32")("finds an npm install in %APPDATA%\\npm", async () => {
    process.env.PATH = "";
    const prefix = npmInstall({ binary: "none", prefix: join(emptyHome, "npm") });
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", path: join(prefix, "claude.cmd"), source: "default" });
  });

  it.skipIf(process.platform !== "win32")("resolves a configured shim when it's checked", async () => {
    process.env.PATH = "";
    const prefix = npmInstall({ binary: "placeholder" });
    await writeConfiguredPath(join(prefix, "claude.cmd"));
    const status = await claudeCliStatus(true);
    expect(status).toMatchObject({ state: "invalid", path: join(prefix, "claude.cmd"), source: "configured" });
    if (status.state === "invalid") expect(status.error).toMatch(/incomplete/);
  });
});

/** npm's claude.cmd for @anthropic-ai/claude-code 2.1.317, as installed. */
const NATIVE_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  String.raw`"%dp0%\node_modules\@anthropic-ai\claude-code\bin\claude.exe"   %*`,
  "",
].join("\r\n");

/** npm's shim for releases up to 2.1.110, which ran cli.js with node. */
const JS_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  String.raw`IF EXIST "%dp0%\node.exe" (`,
  String.raw`  SET "_prog=%dp0%\node.exe"`,
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  String.raw`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@anthropic-ai\claude-code\cli.js" %*`,
  "",
].join("\r\n");

/** Starts like a Windows executable; never run. */
const PE = "MZ fake PE";
/** The package's bin/claude.exe before postinstall replaces it. */
const PLACEHOLDER = 'echo "Error: claude native binary not installed." >&2\nexit 1\n';

/** A fake `npm i -g --prefix` layout. `binary` is what bin/claude.exe holds;
 *  `platform` adds the win32 platform package, nested or hoisted. */
function npmInstall(opts: {
  binary: "native" | "placeholder" | "none";
  platform?: "nested" | "hoisted";
  shim?: string;
  prefix?: string;
}): string {
  const prefix = opts.prefix ?? mkdtempSync(join(tmpdir(), "onops-npm-"));
  mkdirSync(prefix, { recursive: true });
  writeFileSync(join(prefix, "claude.cmd"), opts.shim ?? NATIVE_SHIM);
  const pkg = join(prefix, "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  if (opts.binary !== "none") {
    writeFileSync(join(pkg, "bin", "claude.exe"), opts.binary === "native" ? PE : PLACEHOLDER);
  }
  if (opts.platform) {
    const modules = opts.platform === "nested" ? join(pkg, "node_modules") : join(prefix, "node_modules");
    const dir = join(modules, "@anthropic-ai", `claude-code-win32-${process.arch}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "claude.exe"), PE);
  }
  return prefix;
}

describe.skipIf(process.platform !== "win32")("resolveNpmShim", () => {
  const pkgBin = (prefix: string) => join(prefix, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
  const platformExe = (modules: string) =>
    join(modules, "@anthropic-ai", `claude-code-win32-${process.arch}`, "claude.exe");

  it("resolves the shim to the native binary its postinstall put in place", () => {
    const prefix = npmInstall({ binary: "native" });
    expect(resolveNpmShim(join(prefix, "claude.cmd"))).toEqual({ ok: true, path: pkgBin(prefix) });
  });

  it("falls back to the platform package when postinstall didn't run", () => {
    const nested = npmInstall({ binary: "placeholder", platform: "nested" });
    expect(resolveNpmShim(join(nested, "claude.cmd"))).toEqual({
      ok: true,
      path: platformExe(join(nested, "node_modules", "@anthropic-ai", "claude-code", "node_modules")),
    });
    const hoisted = npmInstall({ binary: "placeholder", platform: "hoisted" });
    expect(resolveNpmShim(join(hoisted, "claude.cmd"))).toEqual({
      ok: true,
      path: platformExe(join(hoisted, "node_modules")),
    });
  });

  it("explains an install that only has the placeholder", () => {
    const prefix = npmInstall({ binary: "placeholder" });
    const r = resolveNpmShim(join(prefix, "claude.cmd"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/incomplete/);
  });

  it("explains a shim whose target is missing", () => {
    const prefix = npmInstall({ binary: "none" });
    const r = resolveNpmShim(join(prefix, "claude.cmd"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain(pkgBin(prefix));
  });

  it("rejects the old JavaScript-based install instead of guessing a node", () => {
    const prefix = npmInstall({ binary: "none", shim: JS_SHIM });
    const r = resolveNpmShim(join(prefix, "claude.cmd"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/2\.1\.110 or earlier/);
  });

  it("rejects a .cmd that isn't an npm shim, and a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "onops-cmd-"));
    writeFileSync(join(dir, "claude.cmd"), "@echo hello\r\n");
    expect(resolveNpmShim(join(dir, "claude.cmd")).ok).toBe(false);
    expect(resolveNpmShim(join(dir, "nope.cmd"))).toEqual({ ok: false, error: "File not found." });
  });

  it("stores a picked shim as its binary, and an unresolvable one as picked", () => {
    const good = npmInstall({ binary: "native" });
    expect(pathToStore(join(good, "claude.cmd"))).toBe(pkgBin(good));
    const bad = npmInstall({ binary: "none" });
    expect(pathToStore(join(bad, "claude.cmd"))).toBe(join(bad, "claude.cmd"));
    expect(pathToStore(String.raw`C:\x\claude.exe`)).toBe(String.raw`C:\x\claude.exe`);
  });
});
