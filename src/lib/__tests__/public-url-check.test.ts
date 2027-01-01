import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLogger = vi.hoisted(() => {
  const l = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: vi.fn() };
  l.child.mockImplementation(() => l);
  return l;
});

vi.mock("@/lib/logger", () => ({ default: mockLogger }));

import { UNUSABLE_NEXTAUTH_URL_MESSAGE, isUnusableNextAuthUrl, warnOnUnusableNextAuthUrl } from "@/lib/public-url-check";

// Values that Chorus cannot use as its address. The second and third parse as a URL, with the host name as the scheme.
const UNUSABLE = [
  "chorus.example.com",
  "localhost:8637",
  "chorus.example.com:8637",
  "//chorus.example.com",
  "www.chorus.example.com/chorus",
  "ftp://chorus.example.com",
  "http://",
  '"https://chorus.example.com"',
  " ",
];

const USABLE = [
  "http://localhost:8637",
  "https://chorus.example.com",
  "https://chorus.example.com/",
  "HTTPS://Chorus.Example.com:8443",
  "http://192.0.2.10:8637",
  "http://[2001:db8::1]:8637",
];

describe("isUnusableNextAuthUrl", () => {
  it.each(UNUSABLE)("refuses %j", (value) => expect(isUnusableNextAuthUrl(value)).toBe(true));
  it.each(USABLE)("accepts %j", (value) => expect(isUnusableNextAuthUrl(value)).toBe(false));
  it.each([undefined, ""])("accepts %j, because the defaults apply", (value) => expect(isUnusableNextAuthUrl(value)).toBe(false));
});

describe("warnOnUnusableNextAuthUrl", () => {
  const original = process.env.NEXTAUTH_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    mockLogger.child.mockImplementation(() => mockLogger);
  });

  afterEach(() => {
    if (original === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = original;
  });

  // The call has the fixed text and nothing else, so the value itself never reaches the log.
  it.each(UNUSABLE)("logs one error for %j, with only the fixed text", (value) => {
    process.env.NEXTAUTH_URL = value;
    warnOnUnusableNextAuthUrl();

    expect(mockLogger.error.mock.calls).toEqual([[{ reason: "nextauth_url_not_http" }, UNUSABLE_NEXTAUTH_URL_MESSAGE]]);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it.each(USABLE)("logs nothing for %j", (value) => {
    process.env.NEXTAUTH_URL = value;
    warnOnUnusableNextAuthUrl();

    expect(mockLogger.child).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("logs nothing when the address is not set or empty", () => {
    delete process.env.NEXTAUTH_URL;
    warnOnUnusableNextAuthUrl();
    process.env.NEXTAUTH_URL = "";
    warnOnUnusableNextAuthUrl();

    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("names the setting and both schemes in one line", () => {
    expect(UNUSABLE_NEXTAUTH_URL_MESSAGE).toContain("NEXTAUTH_URL");
    expect(UNUSABLE_NEXTAUTH_URL_MESSAGE).toContain("http:// or https://");
    expect(UNUSABLE_NEXTAUTH_URL_MESSAGE).not.toContain("\n");
  });

  it("does not change the value", () => {
    process.env.NEXTAUTH_URL = "chorus.example.com";
    warnOnUnusableNextAuthUrl();
    expect(process.env.NEXTAUTH_URL).toBe("chorus.example.com");
  });

  it("never throws when logging fails", () => {
    process.env.NEXTAUTH_URL = "chorus.example.com";
    mockLogger.child.mockImplementation(() => {
      throw new Error("logger broke");
    });
    expect(() => warnOnUnusableNextAuthUrl()).not.toThrow();
  });
});
