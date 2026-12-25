import { afterEach, describe, expect, it, vi } from "vitest";
import { agentIconUrl } from "../agent-icon";

afterEach(() => vi.unstubAllEnvs());

describe("agentIconUrl", () => {
  it("is the avatar image when Chorus has an HTTPS URL", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    expect(agentIconUrl("Bender Test")).toBe("https://chorus.example.test/api/external-comms/avatar.png?seed=Bender+Test");
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["HTTP", "http://localhost:8637"],
    ["malformed", "not a url"],
  ])("is missing when NEXTAUTH_URL is %s", (_case, origin) => {
    vi.stubEnv("NEXTAUTH_URL", origin);
    expect(agentIconUrl("Bender")).toBeUndefined();
  });
});
