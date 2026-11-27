import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EncryptedSecretFile, SecretUnavailableError, type AsyncSafeStorage } from "./secretFile";

/** A fake keyring: "encrypts" by reversing and prefixing, so ciphertext is
 *  recognisably not the plaintext. */
function fakeStorage(over: Partial<AsyncSafeStorage> = {}) {
  const calls = { encrypt: 0, decrypt: 0 };
  const storage: AsyncSafeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => {
      calls.encrypt += 1;
      return Buffer.from(`enc:${[...s].reverse().join("")}`);
    },
    decryptStringAsync: async (b) => {
      calls.decrypt += 1;
      const s = b.toString();
      if (!s.startsWith("enc:")) throw new Error("bad ciphertext");
      return { result: [...s.slice(4)].reverse().join(""), shouldReEncrypt: false };
    },
    ...over,
  };
  return { storage, calls };
}

let dir: string;
let path: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "secretfile-"));
  path = join(dir, "secret.enc");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("EncryptedSecretFile", () => {
  it("round-trips a secret without storing plaintext", async () => {
    const f = new EncryptedSecretFile(path, fakeStorage().storage);
    expect(await f.read()).toBeNull();
    await f.write("sk-or-v1-secret");
    expect(f.exists()).toBe(true);
    expect(readFileSync(path, "utf-8")).not.toContain("secret");
    expect(await f.read()).toBe("sk-or-v1-secret");
    f.clear();
    expect(f.exists()).toBe(false);
    expect(await f.read()).toBeNull();
  });

  it.skipIf(process.platform === "win32")("writes the file owner-only", async () => {
    await new EncryptedSecretFile(path, fakeStorage().storage).write("x");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("refuses to write and reads nothing when encryption is unavailable", async () => {
    const { storage } = fakeStorage();
    await new EncryptedSecretFile(path, storage).write("x");
    const off = new EncryptedSecretFile(path, {
      ...storage,
      isAsyncEncryptionAvailable: async () => false,
    });
    await expect(off.write("y")).rejects.toBeInstanceOf(SecretUnavailableError);
    expect(await off.read()).toBeNull();
    expect(off.exists()).toBe(true); // the existing file is left alone
  });

  it("returns null for a file it can't decrypt", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeFileSync(path, Buffer.from("garbage").toString("base64"));
    expect(await new EncryptedSecretFile(path, fakeStorage().storage).read()).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("re-encrypts when the OS asks to (rotated key)", async () => {
    const base = fakeStorage();
    await new EncryptedSecretFile(path, base.storage).write("pw");
    const rotated: AsyncSafeStorage = {
      ...base.storage,
      decryptStringAsync: async (b) => ({
        ...(await base.storage.decryptStringAsync(b)),
        shouldReEncrypt: true,
      }),
    };
    const before = base.calls.encrypt;
    expect(await new EncryptedSecretFile(path, rotated).read()).toBe("pw");
    expect(base.calls.encrypt).toBe(before + 1); // rewritten
    expect(await new EncryptedSecretFile(path, base.storage).read()).toBe("pw");
  });

  it("still returns the secret when re-encryption fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const base = fakeStorage();
    await new EncryptedSecretFile(path, base.storage).write("pw");
    const failing: AsyncSafeStorage = {
      ...base.storage,
      decryptStringAsync: async (b) => ({ ...(await base.storage.decryptStringAsync(b)), shouldReEncrypt: true }),
      encryptStringAsync: async () => {
        throw new Error("keyring locked");
      },
    };
    expect(await new EncryptedSecretFile(path, failing).read()).toBe("pw");
    warn.mockRestore();
  });
});
