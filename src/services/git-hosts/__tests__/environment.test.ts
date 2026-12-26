import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findCompany: vi.fn(), log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/logger", () => ({ default: { child: () => mocks.log } }));
vi.mock("@/lib/prisma", () => ({ prisma: { company: { findUnique: mocks.findCompany } } }));

import { environmentConnections, environmentToken, reportEnvironmentTokens } from "../environment";
import { githubProvider } from "../providers/github";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const TOKEN = "github_pat_LEAK";
const { info, warn, error } = mocks.log;
const set = (company?: string, token?: string) => {
  vi.stubEnv("GIT_HOST_COMPANY_UUID", company);
  vi.stubEnv("GIT_HOST_GITHUB_TOKEN", token);
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findCompany.mockImplementation(async ({ where }) => where.uuid === COMPANY ? { uuid: COMPANY } : null);
});
afterEach(() => {
  // In every test: no token in the log.
  const lines = [info, warn, error].flatMap(({ mock }) => mock.calls);
  expect(lines.flat().map((part) => part?.err ? String(part.err) : JSON.stringify(part)).join()).not.toContain("LEAK");
  vi.unstubAllEnvs();
});

describe("the report at startup", () => {
  it.each<[string, string | undefined, string]>([
    ["missing", undefined, "GIT_HOST_COMPANY_UUID is not set"],
    ["empty", "  ", "GIT_HOST_COMPANY_UUID is not set"],
    ["malformed", "my-company", "GIT_HOST_COMPANY_UUID is not a UUID"],
    ["the token by mistake", TOKEN, "GIT_HOST_COMPANY_UUID is not a UUID"],
    ["unknown", "22222222-2222-4222-8222-222222222222", "no workspace has the UUID"],
  ])("says why the token is ignored when the workspace is %s", async (_name, company, reason) => {
    set(company, TOKEN);
    await reportEnvironmentTokens();
    expect(warn).toHaveBeenCalledExactlyOnceWith({ variables: ["GIT_HOST_GITHUB_TOKEN"] }, expect.stringContaining(reason));
    expect(info).not.toHaveBeenCalled();
    expect(await environmentConnections()).toEqual([]);
  });

  it("names a token with the wrong format, and that token is never used", async () => {
    set(COMPANY, "ghp_LEAKclassic");
    await reportEnvironmentTokens();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      { variable: "GIT_HOST_GITHUB_TOKEN", reason: expect.stringContaining("fine-grained") }, expect.stringContaining("wrong format"));
    expect(environmentToken(COMPANY, githubProvider)).toBeNull();
    expect(await environmentConnections()).toEqual([]);
  });

  it("confirms a token that is used", async () => {
    set(COMPANY, TOKEN);
    await reportEnvironmentTokens();
    expect(info).toHaveBeenCalledExactlyOnceWith({ variable: "GIT_HOST_GITHUB_TOKEN", companyUuid: COMPANY }, expect.any(String));
    expect(warn).not.toHaveBeenCalled();
    expect(await environmentConnections()).toEqual([{ companyUuid: COMPANY, hostId: "github" }]);
  });

  it.each([["a workspace", COMPANY], ["the token by mistake", TOKEN]])("says that the token is missing when only the workspace variable is set, to %s", async (_name, company) => {
    set(company, undefined);
    await reportEnvironmentTokens();
    expect(warn).toHaveBeenCalledExactlyOnceWith({ variables: ["GIT_HOST_GITHUB_TOKEN"] }, "GIT_HOST_COMPANY_UUID is set, but no Git host token is set");
  });

  it("says nothing when neither is set, and doesn't stop the server when the database fails", async () => {
    set(undefined, undefined);
    await reportEnvironmentTokens();
    expect(warn).not.toHaveBeenCalled();
    set(COMPANY, TOKEN);
    mocks.findCompany.mockRejectedValue(new Error("down"));
    await expect(reportEnvironmentTokens()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledOnce();
  });
});
