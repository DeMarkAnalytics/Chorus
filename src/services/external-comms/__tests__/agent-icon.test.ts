import { afterEach, describe, expect, it, vi } from "vitest";
import { agentIcon } from "../agent-icon";

afterEach(() => vi.unstubAllEnvs());

describe("agentIcon", () => {
  it("uses the avatar image when Chorus has an HTTPS URL", () => {
    vi.stubEnv("NEXTAUTH_URL", "https://chorus.example.test");
    expect(agentIcon("Bender Test")).toEqual({
      iconUrl: "https://chorus.example.test/api/external-comms/avatar.png?seed=Bender+Test",
    });
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["HTTP", "http://localhost:8637"],
    ["malformed", "not a url"],
  ])("falls back to a stable emoji when NEXTAUTH_URL is %s", (_case, origin) => {
    vi.stubEnv("NEXTAUTH_URL", origin);
    const icon = agentIcon("Bender");
    expect(icon).toEqual({ iconEmoji: expect.stringMatching(/^:[a-z_]+:$/) });
    expect(agentIcon("Bender")).toEqual(icon);
  });

  it("gives different agents different emoji", () => {
    vi.stubEnv("NEXTAUTH_URL", undefined);
    const names = Array.from({ length: 50 }, (_, index) => `Agent ${index}`);
    expect(new Set(names.map(name => agentIcon(name).iconEmoji)).size).toBeGreaterThan(8);
  });

  it("handles an empty agent name", () => {
    vi.stubEnv("NEXTAUTH_URL", undefined);
    expect(agentIcon("").iconEmoji).toMatch(/^:[a-z_]+:$/);
  });
});
