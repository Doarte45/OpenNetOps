// Updates for the portable .exe, which electron-updater can't replace.
//
// The check goes through an NsisUpdater (same feed and channel rules), which
// never downloads. When the user asks for the update, this downloads the new
// portable .exe next to the running one and checks it against the sha512 in
// that release's latest-portable.yml (written by .github/workflows/release.yml).
// The new .exe keeps its versioned name and the old one is deleted, so a
// shortcut or pin to the old file stops working (README, "Updates").
// Installing leaves a small script behind and quits: the script waits for the
// old .exe to exit, deletes it and starts the new one.

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, writeFileSync } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { basename, dirname, join } from "node:path";
import type { UpdateCheckResult } from "electron-updater";
import type { Updater } from "./updaterTypes";

export interface PortableDeps {
  /** The portable .exe the user started (PORTABLE_EXECUTABLE_FILE). */
  exePath: string;
  /** Base URL of a version's release assets. */
  assetsUrl(version: string): string;
  fetch(url: string): Promise<Response>;
  /** Where the swap script is written. */
  tempDir: string;
  runDetached(command: string, args: string[]): void;
  quit(): void;
}

export interface PortableMeta {
  version: string;
  path: string;
  sha512: string;
}

/** Parse latest-portable.yml: flat `key: value` lines. */
export function parsePortableMeta(text: string): PortableMeta {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (m) fields.set(m[1], m[2].replace(/^'(.*)'$/, "$1"));
  }
  const version = fields.get("version");
  const path = fields.get("path");
  const sha512 = fields.get("sha512");
  if (!version || !path || !sha512) throw new Error("latest-portable.yml is missing version, path or sha512");
  // A bare file name: it is written next to the running .exe.
  if (!/^[\w.-]+\.exe$/i.test(path)) throw new Error(`latest-portable.yml has an unexpected path: ${path}`);
  return { version, path, sha512 };
}

/** The batch script that swaps the old .exe for the new one once the app has
 *  exited. Gives up deleting the old one after about two minutes. */
export function swapScript(oldExe: string, newExe: string): string {
  const esc = (p: string) => p.replace(/%/g, "%%"); // a batch file expands %
  return [
    "@echo off",
    `set "OLD=${esc(oldExe)}"`,
    `set "NEW=${esc(newExe)}"`,
    "set /a TRIES=0",
    ":wait",
    'del "%OLD%" >nul 2>&1',
    'if not exist "%OLD%" goto start',
    "set /a TRIES+=1",
    "if %TRIES% geq 120 goto start",
    // `timeout` needs a console; this window has none.
    "ping -n 2 127.0.0.1 >nul",
    "goto wait",
    ":start",
    'start "" "%NEW%"',
    '(goto) 2>nul & del "%~f0"',
    "",
  ].join("\r\n");
}

async function sha512OfFile(path: string): Promise<string | null> {
  try {
    await stat(path);
  } catch {
    return null;
  }
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("base64");
}

export class PortableUpdater extends EventEmitter implements Updater {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  /** The version the last check offered. */
  private offered: string | null = null;
  private downloaded: string | null = null;

  constructor(
    private readonly checker: Pick<Updater, "autoDownload" | "autoInstallOnAppQuit" | "logger" | "checkForUpdates">,
    private readonly deps: PortableDeps,
  ) {
    super();
    checker.autoDownload = false;
    checker.autoInstallOnAppQuit = false;
  }

  get logger(): Updater["logger"] {
    return this.checker.logger;
  }
  set logger(logger: Updater["logger"]) {
    this.checker.logger = logger;
  }

  async checkForUpdates(): Promise<UpdateCheckResult | null> {
    const result = await this.checker.checkForUpdates();
    if (result?.isUpdateAvailable) this.offered = result.updateInfo.version;
    return result;
  }

  async downloadUpdate(token?: { readonly cancelled: boolean }): Promise<string[]> {
    const version = this.offered;
    if (!version) throw new Error("no update to download; check first");
    const base = this.deps.assetsUrl(version);
    const metaRes = await this.deps.fetch(`${base}/latest-portable.yml`);
    if (!metaRes.ok) throw new Error(`latest-portable.yml: HTTP ${metaRes.status}`);
    const meta = parsePortableMeta(await metaRes.text());
    if (meta.version !== version) throw new Error(`latest-portable.yml is for ${meta.version}, not ${version}`);
    const target = join(dirname(this.deps.exePath), meta.path);
    if (basename(target).toLowerCase() === basename(this.deps.exePath).toLowerCase()) {
      throw new Error(`already running ${meta.path}`);
    }

    if ((await sha512OfFile(target)) !== meta.sha512) {
      this.logger?.info(`downloading ${meta.path}`);
      const partial = `${target}.download`;
      try {
        const res = await this.deps.fetch(`${base}/${meta.path}`);
        if (!res.ok || !res.body) throw new Error(`${meta.path}: HTTP ${res.status}`);
        const total = Number(res.headers.get("content-length")) || 0;
        let transferred = 0;
        const emitProgress = (percent: number) => this.emit("download-progress", { percent });
        const hash = createHash("sha512");
        // pipeline() turns a write error (disk full, read-only or locked
        // folder) into a rejection; a bare stream would throw it uncaught.
        await pipeline(
          Readable.fromWeb(res.body as WebReadableStream<Uint8Array>),
          async function* (this: void, source: AsyncIterable<Uint8Array>) {
            for await (const chunk of source) {
              if (token?.cancelled) throw new Error("cancelled");
              hash.update(chunk);
              transferred += chunk.length;
              if (total) emitProgress((transferred / total) * 100);
              yield chunk;
            }
          },
          createWriteStream(partial),
        );
        if (hash.digest("base64") !== meta.sha512) throw new Error(`${meta.path}: sha512 mismatch`);
        await rename(partial, target);
      } catch (e) {
        await rm(partial, { force: true }).catch(() => {}); // don't hide the real error
        throw e;
      }
    }
    this.downloaded = target;
    return [target];
  }

  quitAndInstall(): void {
    const newExe = this.downloaded;
    if (!newExe) return;
    const script = join(this.deps.tempDir, `opennetops-update-${Date.now()}.cmd`);
    try {
      writeFileSync(script, swapScript(this.deps.exePath, newExe));
    } catch (e) {
      this.emit("error", new Error(`could not write the update script: ${String(e)}`));
      return;
    }
    try {
      this.deps.runDetached("cmd.exe", ["/d", "/c", script]);
    } catch (e) {
      this.emit("error", new Error(`could not start the update script: ${String(e)}`));
      return;
    }
    this.deps.quit();
  }
}
