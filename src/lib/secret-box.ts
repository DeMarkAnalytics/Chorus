import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const KEY_ENV = "DESIGN_CREDENTIALS_KEY";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export type SecretBoxErrorCode = "key_missing" | "key_invalid" | "malformed" | "unsupported_version" | "tampered";

export class SecretBoxError extends Error {
  constructor(readonly code: SecretBoxErrorCode, message: string) {
    super(message);
    this.name = "SecretBoxError";
  }
}

export type SecretBoxStatus = { available: true } | { available: false; reason: "key_missing" | "key_invalid" };

function loadKey(): Buffer {
  const raw = process.env[KEY_ENV]?.trim();
  if (!raw) throw new SecretBoxError("key_missing", `${KEY_ENV} is not set; credential storage is disabled`);
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new SecretBoxError("key_invalid", `${KEY_ENV} must be 32 bytes, base64-encoded`);
  return key;
}

export function getSecretBoxStatus(): SecretBoxStatus {
  try {
    loadKey();
    return { available: true };
  } catch (e) {
    return { available: false, reason: (e as SecretBoxError).code as "key_missing" | "key_invalid" };
  }
}

// Stored form: v1:<iv>:<tag>:<ciphertext>, each part base64.
export function encryptSecret(plaintext: string): string {
  const key = loadKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function decryptSecret(stored: string): string {
  const key = loadKey();
  const parts = stored.split(":");
  if (parts.length !== 4) throw new SecretBoxError("malformed", "Stored secret is malformed");
  const [version, ivB64, tagB64, bodyB64] = parts;
  if (version !== VERSION) throw new SecretBoxError("unsupported_version", `Unsupported secret version ${version}`);
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new SecretBoxError("malformed", "Stored secret is malformed");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(bodyB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretBoxError("tampered", "Stored secret failed authentication");
  }
}
