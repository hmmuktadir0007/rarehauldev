/**
 * Secrets — spec §8.1, §13, §14 (Phase 6).
 * AES-256-GCM encryption for gateway / source credentials stored in the
 * database. The key comes ONLY from the `ENCRYPTION_KEY` environment
 * variable (32 bytes, as 64 hex chars or base64) — there is no fallback
 * and no hard-coded key anywhere in the repo. A missing or malformed key
 * throws a clear error at call time.
 *
 * Wire format: "v1:" + base64(iv[12] || authTag[16] || ciphertext).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

function readKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      "ENCRYPTION_KEY is not set. Set it to 32 random bytes as hex (64 characters) or base64 — generate one with: openssl rand -hex 32"
    );
  }
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw.trim())) {
    key = Buffer.from(raw.trim(), "hex");
  } else {
    key = Buffer.from(raw.trim(), "base64");
  }
  if (key.length !== 32) {
    throw new Error("ENCRYPTION_KEY must be 32 bytes (64 hex characters or 44 base64 characters)");
  }
  return key;
}

export function encryptSecret(plain: string): string {
  if (typeof plain !== "string" || plain.length === 0) {
    throw new Error("Cannot encrypt an empty secret");
  }
  const key = readKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${Buffer.concat([iv, tag, ciphertext]).toString("base64")}`;
}

export function decryptSecret(cipherText: string): string {
  if (typeof cipherText !== "string" || !cipherText.startsWith("v1:")) {
    throw new Error("Unrecognised encrypted secret format (expected v1:...)");
  }
  const key = readKey();
  const data = Buffer.from(cipherText.slice(3), "base64");
  if (data.length < 12 + 16 + 1) throw new Error("Encrypted secret is too short to be valid");
  const iv = data.subarray(0, 12);
  const tag = data.subarray(12, 28);
  const ciphertext = data.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/** HMAC-SHA256 of a message with the same ENCRYPTION_KEY (simulation tokens). */
export function hmacHex(message: string): string {
  const key = readKey();
  return createHmac("sha256", key).update(message, "utf8").digest("hex");
}

/** Display masking for a stored secret: first 4 + "…" + last 4. */
export function maskSecret(v: string): string {
  if (!v) return "—";
  if (v.length < 9) return "****";
  return `${v.slice(0, 4)}…${v.slice(-4)}`;
}
