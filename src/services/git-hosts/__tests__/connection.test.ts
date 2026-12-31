import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, secretAad } from "@/lib/secret-box";
import type { AuthContext } from "@/types/auth";

type Row = { companyUuid: string; hostId: string; secret: string; lastError: string | null; [key: string]: unknown };
const mocks = vi.hoisted(() => ({ auth: null as unknown, rows: new Map<string, Record<string, unknown>>(), logLines: [] as unknown[][] }));

vi.mock("@/lib/auth", () => ({ getAuthContext: async () => mocks.auth }));
vi.mock("@/lib/logger", () => {
  // Errors have no enumerable text, so spell it out as the real logger does.
  const plain = (value: unknown): unknown => value instanceof Error ? { ...value, name: value.name, message: value.message, stack: value.stack, cause: plain(value.cause) }
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : value;
  const record = (...args: unknown[]) => { mocks.logLines.push(args.map(plain)); };
  const log = { info: record, warn: record, error: record, debug: record, child: () => log };
  return { default: log, createRequestLogger: () => log };
});
vi.mock("@/lib/prisma", () => {
  type Key = { companyUuid: string; hostId: string };
  const id = ({ companyUuid, hostId }: Key) => `${companyUuid}/${hostId}`;
  return { prisma: { gitHostConnection: {
    findUnique: async ({ where }: { where: { companyUuid_hostId: Key } }) => mocks.rows.get(id(where.companyUuid_hostId)) ?? null,
    upsert: async ({ where, create, update }: { where: { companyUuid_hostId: Key }; create: object; update: object }) => {
      const key = id(where.companyUuid_hostId);
      mocks.rows.set(key, mocks.rows.has(key) ? { ...mocks.rows.get(key), ...update } : { ...create });
    },
    deleteMany: async ({ where }: { where: Key }) => { mocks.rows.delete(id(where)); },
  }, gitHostEnvironmentState: { findUnique: async () => null } } };
});

import { DELETE, GET, PUT } from "@/app/api/git-hosts/[hostId]/connection/route";
import { getConnectionContext } from "../connection.service";
import { readGitHostPullRequests, type GitHostProvider } from "../provider";
import { getGitHost, listGitHosts, registerGitHostForTests } from "../registry";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const TOKEN = "github_pat_LEAKone";
const NEW_TOKEN = "github_pat_LEAKtwo";
const admin = { type: "user", companyUuid: COMPANY, actorUuid: "admin-1", workspaceAdmin: true } as AuthContext;
const fetchMock = vi.fn();

const accepted = (login = "octo") => () => new Response(JSON.stringify({ data: { viewer: { login } } }), { headers: { "github-authentication-token-expiration": "2027-01-31 09:30:00 UTC" } });
const at = (hostId: string) => ({ params: Promise.resolve({ hostId }) });
const request = (method: string, body?: string) => new NextRequest("http://chorus.test/api/git-hosts/x/connection", { method, ...(body !== undefined && { body }) });
const responses: string[] = [];
async function answer(response: Response) {
  const text = await response.text();
  responses.push(text, JSON.stringify([...response.headers]));
  return { status: response.status, ...JSON.parse(text) };
}
const get = async (hostId = "github") => answer(await GET(request("GET"), at(hostId)));
const put = async (body: unknown, hostId = "github") => answer(await PUT(request("PUT", typeof body === "string" ? body : JSON.stringify(body)), at(hostId)));
const del = async (hostId = "github") => answer(await DELETE(request("DELETE"), at(hostId)));
const row = (company = COMPANY, hostId = "github") => mocks.rows.get(`${company}/${hostId}`) as Row | undefined;

beforeEach(() => {
  mocks.auth = admin;
  mocks.rows.clear();
  mocks.logLines.length = 0;
  responses.length = 0;
  vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset().mockImplementation(async () => accepted()());
});
afterEach(() => {
  // In every test: the token is in no response, header, error or log line.
  expect(JSON.stringify([responses, mocks.logLines])).not.toContain("LEAK");
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("connecting", () => {
  it("starts without a connection", async () => {
    expect(await get()).toMatchObject({ status: 200, data: { hostId: "github", connected: false, secretsWritable: true, account: null, problem: null } });
    expect(await getConnectionContext(COMPANY, "github")).toBeNull();
    expect(await getConnectionContext(COMPANY, "unknown")).toBeNull();
  });

  it("checks a token, stores it encrypted and shows whose it is", async () => {
    const result = await put({ token: ` ${TOKEN}\n` });
    expect(result).toMatchObject({ status: 200, data: { connected: true, account: "octo", tokenExpiresAt: "2027-01-31T09:30:00.000Z", lastOkAt: expect.any(String), problem: null } });
    expect(await get()).toMatchObject({ data: result.data });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(row())).not.toContain("LEAK");
    expect(row()).toMatchObject({ updatedByUuid: "admin-1" });
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ ok: true, token: TOKEN, provider: { id: "github" } });
  });

  it("names the permissions that the token lacks for the checks", async () => {
    await put({ token: TOKEN });
    expect((await get()).data.missingPermissions).toEqual([]);
    row()!.missingPermissions = ["actions"];
    expect((await get()).data).toMatchObject({ missingPermissions: ["actions"], problem: null });
  });

  it("binds the stored token to its company and host", async () => {
    await put({ token: TOKEN });
    const { secret } = row()!;
    const open = (...aad: string[]) => decryptSecret(secret, secretAad(...aad), "CHORUS_SECRETS_KEY");
    expect(open("git-host", COMPANY, "github")).toBe(TOKEN);
    expect(() => open("git-host", OTHER, "github")).toThrow();
    expect(() => open("git-host", COMPANY, "other")).toThrow();
    mocks.rows.set(`${OTHER}/github`, { ...row()!, companyUuid: OTHER });
    expect(await getConnectionContext(OTHER, "github")).toEqual({ ok: false, code: "token_unreadable" });
  });

  it("replaces a token and clears the old error", async () => {
    await put({ token: TOKEN });
    row()!.lastError = "auth";
    expect(await get()).toMatchObject({ data: { problem: "auth" } });
    fetchMock.mockImplementation(async () => accepted("hubber")());
    expect(await put({ token: NEW_TOKEN })).toMatchObject({ data: { account: "hubber", problem: null } });
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ token: NEW_TOKEN });
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["TOKEN_REJECTED", () => new Response(JSON.stringify({ message: `Bad credentials ${NEW_TOKEN}` }), { status: 401 })],
    ["RATE_LIMITED", () => new Response("{}", { status: 429 })],
    ["TIMEOUT", () => Promise.reject(new DOMException("slow", "TimeoutError"))],
    ["UPSTREAM", () => Promise.reject(new TypeError(`"Bearer ${NEW_TOKEN}" is an invalid header value`))],
  ])("stores nothing after %s and keeps the old token", async (code, reply) => {
    fetchMock.mockImplementation(async () => reply());
    expect(await put({ token: NEW_TOKEN })).toMatchObject({ status: 422, error: { code } });
    expect(mocks.rows.size).toBe(0);

    fetchMock.mockImplementation(async () => accepted()());
    await put({ token: TOKEN });
    const before = { ...row() };
    fetchMock.mockImplementation(async () => reply());
    expect(await put({ token: NEW_TOKEN })).toMatchObject({ status: 422, error: { code } });
    expect(row()).toEqual(before);
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ token: TOKEN });
  });

  it("refuses a token that is not fine-grained, with the reason, and does not send it", async () => {
    expect(await put({ token: "ghp_LEAKclassic" })).toMatchObject({ status: 422, error: { code: "TOKEN_FORMAT", message: expect.stringContaining("fine-grained") } });
    expect(await put({ token: `${TOKEN}\nX-Header: LEAK` })).toMatchObject({ status: 422, error: { code: "TOKEN_FORMAT" } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.rows.size).toBe(0);
  });

  it.each([[{}], [{ token: "" }], [{ token: " " }], [{ token: ["github_pat_LEAK"] }], [null], ["text"]])("asks for a token when the body is %j", async body => {
    expect(await put(JSON.stringify(body))).toMatchObject({ status: 422, error: { code: "TOKEN_REQUIRED" } });
  });

  it("does not repeat a body that is not JSON", async () => {
    expect(await put(TOKEN)).toMatchObject({ status: 400 });
  });

  it("disconnects, and again without a connection", async () => {
    await put({ token: TOKEN });
    expect(await del()).toMatchObject({ status: 200, data: { connected: false, account: null } });
    expect(mocks.rows.size).toBe(0);
    expect(await del()).toMatchObject({ status: 200, data: { connected: false } });
  });

  it("changes only the caller's own company", async () => {
    await put({ token: TOKEN });
    mocks.auth = { ...admin, companyUuid: OTHER };
    expect(await get()).toMatchObject({ data: { connected: false } });
    await del();
    expect(row()).toBeDefined();
  });
});

describe("the encryption key", () => {
  it.each([undefined, "not-a-key"])("refuses to store a token when it is %j, without sending the token", async key => {
    vi.stubEnv("CHORUS_SECRETS_KEY", key);
    expect(await get()).toMatchObject({ data: { secretsWritable: false } });
    expect(await put({ token: TOKEN })).toMatchObject({ status: 409, error: { code: "SECRETS_UNAVAILABLE", message: expect.stringContaining("CHORUS_SECRETS_KEY") } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a stored token that can't be decrypted, and still disconnects", async () => {
    await put({ token: TOKEN });
    vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
    expect(await get()).toMatchObject({ data: { connected: true, secretsWritable: false, problem: "token_unreadable" } });
    expect(await getConnectionContext(COMPANY, "github")).toEqual({ ok: false, code: "token_unreadable" });
    // Also during a pause that the host asked for before.
    Object.assign(row()!, { lastError: "auth", pausedUntil: new Date(Date.now() + 60_000) });
    expect(await get()).toMatchObject({ data: { problem: "token_unreadable" } });
    expect(await getConnectionContext(COMPANY, "github")).toEqual({ ok: false, code: "token_unreadable" });
    expect(await del()).toMatchObject({ data: { connected: false, problem: null } });
  });
});

describe("a token from the environment", () => {
  beforeEach(() => {
    vi.stubEnv("GIT_HOST_COMPANY_UUID", COMPANY);
    vi.stubEnv("GIT_HOST_GITHUB_TOKEN", NEW_TOKEN);
  });

  it("wins over the saved one and can't be changed here", async () => {
    vi.stubEnv("GIT_HOST_GITHUB_TOKEN", undefined);
    await put({ token: TOKEN });
    const saved = { ...row() };
    fetchMock.mockClear();
    vi.stubEnv("GIT_HOST_GITHUB_TOKEN", NEW_TOKEN);
    expect(await get()).toMatchObject({ data: { connected: true, envVar: "GIT_HOST_GITHUB_TOKEN", account: null } });
    for (const refused of [await put({ token: TOKEN }), await del()]) {
      expect(refused).toMatchObject({ status: 409, error: { code: "ENV_OVERRIDE", message: expect.stringContaining("GIT_HOST_GITHUB_TOKEN") } });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row()).toEqual(saved);
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ token: NEW_TOKEN });
    vi.stubEnv("GIT_HOST_GITHUB_TOKEN", undefined);
    expect(await get()).toMatchObject({ data: { envVar: null, account: "octo" } });
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ token: TOKEN });
  });

  it("leaves another company's connection alone", async () => {
    mocks.auth = { ...admin, companyUuid: OTHER };
    expect(await get()).toMatchObject({ data: { connected: false, envVar: null } });
    expect(await put({ token: TOKEN })).toMatchObject({ status: 200, data: { envVar: null } });
    expect(await getConnectionContext(OTHER, "github")).toMatchObject({ token: TOKEN });
  });
});

describe("access", () => {
  it.each<[string, object | null, number]>([
    ["nobody", null, 401],
    ["a user", { type: "user", companyUuid: COMPANY, actorUuid: "u" }, 403],
    ["a user who is not a workspace admin", { type: "user", companyUuid: COMPANY, actorUuid: "u", workspaceAdmin: false }, 403],
    ["an agent with every permission", { type: "agent", companyUuid: COMPANY, actorUuid: "a", roles: ["admin_agent"], permissions: ["project:admin", "design:admin"], workspaceAdmin: true }, 403],
    ["a super admin", { type: "super_admin", companyUuid: COMPANY, actorUuid: "s" }, 403],
  ])("refuses %s", async (_name, auth, status) => {
    await put({ token: TOKEN });
    fetchMock.mockClear();
    mocks.auth = auth;
    for (const result of [await get(), await put({ token: NEW_TOKEN }), await del(), await get("unknown")]) {
      expect(result).toMatchObject({ status, success: false });
      expect(result.data).toBeUndefined();
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getConnectionContext(COMPANY, "github")).toMatchObject({ token: TOKEN });
  });

  it("answers 404 for an unknown host", async () => {
    for (const result of [await get("nope"), await put({ token: TOKEN }, "nope"), await del("nope")]) expect(result).toMatchObject({ status: 404 });
  });
});

describe("a provider that only a test registers", () => {
  const forge: GitHostProvider = {
    id: "forge", displayName: "Forge", domain: "forge.test", tokenEnvVar: "GIT_HOST_FORGE_TOKEN",
    parseRepository: repo => ({ repo, url: `https://forge.test/${repo}` }),
    parsePullRequestUrl: () => null,
    branchUrl: (repo, branch) => `https://forge.test/${repo}/${branch}`,
    validateToken: token => token.startsWith("forge-") ? { ok: true } : { ok: false, error: "Forge tokens start with forge-" },
    checkConnection: async () => ({ ok: true, account: "smith", tokenExpiresAt: null }),
    readPullRequests: async (_ctx, refs) => refs.map(() => ({ ok: false, code: "no_access", message: "no" })),
  };
  let unregister: () => void;
  beforeEach(() => { unregister = registerGitHostForTests(forge); });
  afterEach(() => {
    unregister();
    expect(listGitHosts().map(({ id }) => id)).toEqual(["github"]);
  });

  it("connects through the same code", async () => {
    expect(getGitHost("forge")).toBe(forge);
    expect(await put({ token: TOKEN }, "forge")).toMatchObject({ status: 422, error: { code: "TOKEN_FORMAT", message: "Forge tokens start with forge-" } });
    expect(await put({ token: "forge-LEAK" }, "forge")).toMatchObject({ data: { hostId: "forge", connected: true, account: "smith", tokenExpiresAt: null } });
    expect(await getConnectionContext(COMPANY, "forge")).toMatchObject({ ok: true, token: "forge-LEAK", provider: { id: "forge" } });
    expect(await get("github")).toMatchObject({ data: { connected: false } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives results, and no text of the error, when it throws", async () => {
    const broken = (error: unknown): GitHostProvider => ({ ...forge, checkConnection: () => Promise.reject(error), readPullRequests: () => Promise.reject(error) });
    const ctx = { token: "forge-LEAK", signal: new AbortController().signal };
    const refs = [{ repo: "a/b", number: 1 }, { repo: "a/b", number: 2 }];
    const failed = await readGitHostPullRequests(broken(new Error("forge-LEAK")), ctx, refs);
    expect(failed).toMatchObject([{ ok: false, code: "upstream" }, { ok: false, code: "upstream" }]);
    expect(JSON.stringify(failed)).not.toContain("LEAK");
    expect(await readGitHostPullRequests(broken(new DOMException("slow", "AbortError")), ctx, refs)).toMatchObject([{ code: "timeout" }, { code: "timeout" }]);
    expect(await readGitHostPullRequests(broken(null), ctx, [])).toEqual([]);
    expect(await readGitHostPullRequests(forge, ctx, refs)).toHaveLength(2);

    forge.checkConnection = broken("forge-LEAK").checkConnection;
    expect(await put({ token: "forge-LEAK" }, "forge")).toMatchObject({ status: 422, error: { code: "UPSTREAM" } });
    expect(row(COMPANY, "forge")).toBeUndefined();
  });
});
