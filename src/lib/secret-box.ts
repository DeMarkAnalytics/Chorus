import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const KEY_ENV = "DESIGN_CREDENTIALS_KEY";
export const CHORUS_SECRETS_KEY_ENV = "CHORUS_SECRETS_KEY";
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

function readKey(keyEnv: string = KEY_ENV): { key: Buffer } | { reason: "key_missing" | "key_invalid"; message: string } {
  const raw = process.env[keyEnv]?.trim();
  if (!raw) return { reason: "key_missing", message: `${keyEnv} is not set; credential storage is disabled` };
  const key = Buffer.from(raw, "base64");
  if (!/^[A-Za-z0-9+/]{43}=$/.test(raw) || key.length !== 32) return { reason: "key_invalid", message: `${keyEnv} must be 32 bytes, base64-encoded` };
  return { key };
}

function loadKey(keyEnv?: string): Buffer {
  const result = readKey(keyEnv);
  if ("key" in result) return result.key;
  throw new SecretBoxError(result.reason, result.message);
}

export function getSecretBoxStatus(keyEnv?: string): SecretBoxStatus {
  const result = readKey(keyEnv);
  return "key" in result ? { available: true } : { available: false, reason: result.reason };
}

// Unambiguous AAD from the parts that identify the owning row, e.g. secretAad(company, provider, actorType, actorUuid).
export function secretAad(...parts: string[]): string {
  return JSON.stringify(parts);
}

// `keyEnv` names the env var holding the key (default DESIGN_CREDENTIALS_KEY).
// Stored form: v1:<iv>:<tag>:<ciphertext>, each part base64. `aad` binds the ciphertext to its row,
// so a copied value fails to decrypt elsewhere; decryptSecret needs the same value.
export function encryptSecret(plaintext: string, aad: string, keyEnv?: string): string {
  const key = loadKey(keyEnv);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(":");
}

export function decryptSecret(stored: string, aad: string, keyEnv?: string): string {
  const key = loadKey(keyEnv);
  const parts = stored.split(":");
  const malformed = () => new SecretBoxError("malformed", "Stored secret is malformed");
  if (parts.length !== 4) throw malformed();
  const [version, ivB64, tagB64, bodyB64] = parts;
  if (version !== VERSION) throw new SecretBoxError("unsupported_version", "Unsupported secret version");
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw malformed();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    decipher.setAAD(Buffer.from(aad, "utf8"));
    return Buffer.concat([decipher.update(Buffer.from(bodyB64, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretBoxError("tampered", "Stored secret failed authentication");
  }
}
