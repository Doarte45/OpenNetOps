// A secret stored in its own file, encrypted with the OS keyring through
// Electron's safeStorage (base64 of the ciphertext). Used for the OpenRouter
// API key and the remembered GNS3 password.
//
// Uses the async safeStorage API: the sync one is deprecated since Electron
// 45, and on Linux it can block the main process while the keyring starts up
// or asks to be unlocked. Files written by the old sync API decrypt fine here.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** The parts of Electron's safeStorage this uses (injectable for tests). */
export interface AsyncSafeStorage {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

export class SecretUnavailableError extends Error {}

export class EncryptedSecretFile {
  constructor(
    private readonly path: string,
    private readonly storage: AsyncSafeStorage,
    /** Short name for log lines, e.g. "openrouter.key.enc". */
    private readonly label: string = path,
  ) {}

  /** Whether a secret is stored (without decrypting it). */
  exists(): boolean {
    return existsSync(this.path);
  }

  available(): Promise<boolean> {
    return this.storage.isAsyncEncryptionAvailable();
  }

  /** The stored secret, or null when there is none, encryption is
   *  unavailable, or the file can't be decrypted (e.g. copied from another
   *  machine). Rewrites the file when the OS asks for re-encryption (its key
   *  was rotated or a stronger one became available). */
  async read(): Promise<string | null> {
    if (!this.exists()) return null;
    if (!(await this.available())) return null;
    let secret: string;
    try {
      const encrypted = Buffer.from(readFileSync(this.path, "utf-8"), "base64");
      const { result, shouldReEncrypt } = await this.storage.decryptStringAsync(encrypted);
      secret = result;
      if (shouldReEncrypt) {
        try {
          await this.write(secret);
        } catch (e) {
          // Still readable as it is; try again next time.
          console.warn(`[main] failed to re-encrypt ${this.label}:`, e);
        }
      }
    } catch (e) {
      console.warn(`[main] failed to read ${this.label}:`, e);
      return null;
    }
    return secret;
  }

  /** Encrypt and store `secret` (atomically, owner-only). Throws
   *  SecretUnavailableError when the OS can't encrypt. */
  async write(secret: string): Promise<void> {
    if (!(await this.available())) {
      throw new SecretUnavailableError("OS encryption is unavailable");
    }
    const encrypted = (await this.storage.encryptStringAsync(secret)).toString("base64");
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, encrypted, { encoding: "utf-8", mode: 0o600 });
    renameSync(tmp, this.path);
  }

  clear(): void {
    if (this.exists()) rmSync(this.path);
  }
}
