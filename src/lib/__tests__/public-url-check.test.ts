import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLogger = vi.hoisted(() => {
  const l = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: vi.fn() };
  l.child.mockImplementation(() => l);
  return l;
});

vi.mock("@/lib/logger", () => ({ default: mockLogger }));

import { httpOrigin } from "@/lib/chorus-link";
import { MALFORMED_NEXTAUTH_URL_MESSAGE, isMalformedNextAuthUrl, warnOnMalformedNextAuthUrl } from "@/lib/public-url-check";

// Values that Chorus does not use as its address. The second and third parse as a URL, with the host name as the scheme.
const DROPPED = [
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

// Values that the URL parser repairs to an http or https address. Chorus can use them, but they do not begin with http:// or https://.
const REPAIRED = [
  "https:chorus.example.com",
  "https:/chorus.example.com",
  "http:chorus.example.com:8637",
  "HTTPS:chorus.example.com",
  "https:\\\\chorus.example.com",
];

const MALFORMED = [...DROPPED, ...REPAIRED];

const CORRECT = [
  "http://localhost:8637",
  "https://chorus.example.com",
  "https://chorus.example.com/",
  "https://chorus.example.com/chorus",
  "HTTPS://Chorus.Example.com:8443",
  "http://192.0.2.10:8637",
  "http://[2001:db8::1]:8637",
  " https://chorus.example.com ",
];

describe("the test values", () => {
  it.each(DROPPED)("%j is not an address for the routes", (value) => expect(httpOrigin(value)).toBeUndefined());
  it.each(REPAIRED)("%j is an address for the routes", (value) => expect(httpOrigin(value)).toMatch(/^https?:\/\/chorus\.example\.com/));
});

describe("isMalformedNextAuthUrl", () => {
  it.each(MALFORMED)("refuses %j", (value) => expect(isMalformedNextAuthUrl(value)).toBe(true));
  it.each(CORRECT)("accepts %j", (value) => expect(isMalformedNextAuthUrl(value)).toBe(false));
  it.each([undefined, ""])("accepts %j, because the defaults apply", (value) => expect(isMalformedNextAuthUrl(value)).toBe(false));
});

describe("warnOnMalformedNextAuthUrl", () => {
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
  it.each(MALFORMED)("logs one error for %j, with only the fixed text", (value) => {
    process.env.NEXTAUTH_URL = value;
    warnOnMalformedNextAuthUrl();

    expect(mockLogger.error.mock.calls).toEqual([[{ reason: "nextauth_url_not_http" }, MALFORMED_NEXTAUTH_URL_MESSAGE]]);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it.each(CORRECT)("logs nothing for %j", (value) => {
    process.env.NEXTAUTH_URL = value;
    warnOnMalformedNextAuthUrl();

    expect(mockLogger.child).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("logs nothing when the address is not set or empty", () => {
    delete process.env.NEXTAUTH_URL;
    warnOnMalformedNextAuthUrl();
    process.env.NEXTAUTH_URL = "";
    warnOnMalformedNextAuthUrl();

    expect(mockLogger.error).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("names the setting and both schemes in one line", () => {
    expect(MALFORMED_NEXTAUTH_URL_MESSAGE).toContain("NEXTAUTH_URL");
    expect(MALFORMED_NEXTAUTH_URL_MESSAGE).toContain("http:// or https://");
    expect(MALFORMED_NEXTAUTH_URL_MESSAGE).not.toContain("\n");
  });

  it("does not change the value", () => {
    process.env.NEXTAUTH_URL = "chorus.example.com";
    warnOnMalformedNextAuthUrl();
    expect(process.env.NEXTAUTH_URL).toBe("chorus.example.com");
  });

  it("never throws when logging fails", () => {
    process.env.NEXTAUTH_URL = "chorus.example.com";
    mockLogger.child.mockImplementation(() => {
      throw new Error("logger broke");
    });
    expect(() => warnOnMalformedNextAuthUrl()).not.toThrow();
  });
});
