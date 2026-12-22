import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, encryptSecret, getSecretBoxStatus, secretAad, SecretBoxError } from "../secret-box";

const AAD = secretAad("c1", "figma", "user", "u1");
const enc = (plain: string) => encryptSecret(plain, AAD);
const dec = (stored: string) => decryptSecret(stored, AAD);

const KEY = randomBytes(32).toString("base64");

function codeOf(fn: () => unknown) {
  try { fn(); } catch (e) { return e instanceof SecretBoxError ? e.code : "other"; }
  return "none";
}

describe("secret-box", () => {
  beforeEach(() => vi.stubEnv("DESIGN_CREDENTIALS_KEY", KEY));
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips and uses the v1:<iv>:<tag>:<ciphertext> format", () => {
    const stored = enc("tok-123 ✓");
    expect(stored.split(":")).toHaveLength(4);
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain("tok-123");
    expect(dec(stored)).toBe("tok-123 ✓");
  });

  it("uses a fresh IV per encryption", () => {
    expect(enc("same")).not.toBe(enc("same"));
  });

  it("rejects tampered ciphertext, tag and iv", () => {
    const [v, iv, tag, body] = enc("secret").split(":");
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      buf[0] ^= 1;
      return buf.toString("base64");
    };
    expect(codeOf(() => dec([v, iv, tag, flip(body)].join(":")))).toBe("tampered");
    expect(codeOf(() => dec([v, iv, flip(tag), body].join(":")))).toBe("tampered");
    expect(codeOf(() => dec([v, flip(iv), tag, body].join(":")))).toBe("tampered");
  });

  it("binds the ciphertext to its aad", () => {
    const stored = enc("secret");
    expect(dec(stored)).toBe("secret");
    expect(codeOf(() => decryptSecret(stored, secretAad("c1", "figma", "user", "u2")))).toBe("tampered");
    expect(codeOf(() => decryptSecret(stored, ""))).toBe("tampered");
  });

  it("builds an unambiguous aad from its parts", () => {
    expect(secretAad("a|b", "c")).not.toBe(secretAad("a", "b|c"));
  });

  it.each([
    ["base64url alphabet", randomBytes(32).toString("base64url")],
    ["stray characters", `${randomBytes(32).toString("base64").slice(0, 43)}!=`],
    ["trailing garbage", `${randomBytes(32).toString("base64")}AAAA`],
  ])("rejects a key with %s", (_name, key) => {
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", key);
    expect(getSecretBoxStatus()).toEqual({ available: false, reason: "key_invalid" });
  });

  it("does not echo the stored version in the error", () => {
    expect(() => dec(enc("x").replace(/^v1/, "v9-evil"))).toThrow("Unsupported secret version");
    expect(() => dec(enc("x").replace(/^v1/, "v9-evil"))).not.toThrow(/evil/);
  });

  it("rejects a different key", () => {
    const stored = enc("secret");
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", randomBytes(32).toString("base64"));
    expect(codeOf(() => dec(stored))).toBe("tampered");
  });

  it("rejects malformed and unsupported-version input", () => {
    expect(codeOf(() => dec("garbage"))).toBe("malformed");
    expect(codeOf(() => dec("v1:AA:AA:AA"))).toBe("malformed");
    expect(codeOf(() => dec(enc("x").replace(/^v1/, "v2")))).toBe("unsupported_version");
  });

  it("reports key_missing clearly when the key is unset", () => {
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", "");
    expect(getSecretBoxStatus()).toEqual({ available: false, reason: "key_missing" });
    expect(codeOf(() => enc("x"))).toBe("key_missing");
    expect(() => enc("x")).toThrow(/DESIGN_CREDENTIALS_KEY is not set/);
    expect(codeOf(() => dec("v1:a:b:c"))).toBe("key_missing");
  });

  it("reports key_invalid for a key that is not 32 bytes", () => {
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", Buffer.alloc(16).toString("base64"));
    expect(getSecretBoxStatus()).toEqual({ available: false, reason: "key_invalid" });
    expect(codeOf(() => enc("x"))).toBe("key_invalid");
  });

  it("reports available with a valid key", () => {
    expect(getSecretBoxStatus()).toEqual({ available: true });
  });

  it("reads the key from the env var the caller names, independent of the design key", () => {
    vi.stubEnv("OTHER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("DESIGN_CREDENTIALS_KEY", undefined);
    expect(getSecretBoxStatus()).toEqual({ available: false, reason: "key_missing" });
    expect(getSecretBoxStatus("OTHER_KEY")).toEqual({ available: true });
    const stored = encryptSecret("tok", AAD, "OTHER_KEY");
    expect(decryptSecret(stored, AAD, "OTHER_KEY")).toBe("tok");
    expect(codeOf(() => decryptSecret(stored, AAD))).toBe("key_missing");
  });
});
