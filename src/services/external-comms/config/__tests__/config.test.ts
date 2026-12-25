import { randomBytes } from "node:crypto";
import { recordNotFound } from "../../../__tests__/record-not-found";
import { createTranslator } from "next-intl";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret, secretAad } from "@/lib/secret-box";
import en from "../../../../../messages/en.json";
import ja from "../../../../../messages/ja.json";
import ko from "../../../../../messages/ko.json";
import zh from "../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  verify: vi.fn(),
  startExternalComms: vi.fn(),
  rows: new Map<string, Record<string, unknown>>(),
  identities: [] as { provider: string; companyUuid: string; userUuid: string; externalUser: string }[],
  users: new Set<string>(),
  directory: [] as Record<string, unknown>[],
  companies: [] as { uuid: string }[],
  served: undefined as string | undefined,
  targets: new Set<string>(),
  connection: null as { inboundConnected: boolean; inboundUpdatedAt: Date | null } | null,
}));

vi.mock("@/lib/auth", () => ({ getAuthContext: mocks.getAuthContext }));
vi.mock("@/lib/logger", async importOriginal => {
  const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => quiet };
  return { ...(await importOriginal<typeof import("@/lib/logger")>()), default: quiet, createRequestLogger: () => quiet };
});
vi.mock("../../index", () => ({ startExternalComms: mocks.startExternalComms }));
vi.mock("../../targets", () => ({
  boundCompany: async () => process.env.EXTERNAL_COMMS_SLACK_COMPANY_UUID || mocks.served,
  findTarget: async (_db: unknown, _type: string, uuid: string, companyUuid: string) => mocks.targets.has(`${companyUuid}:${uuid}`) ? { uuid } : null,
}));
vi.mock("../../providers/slack/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../providers/slack/adapter")>()),
  verifySlackTokens: mocks.verify,
}));
vi.mock("@/lib/prisma", () => {
  const person = { companyUuid: "11111111-1111-4111-8111-111111111111", status: "active", deletedAt: null, name: null, username: null, email: null, localEmail: null };
  const db: Record<string, unknown> = {
    externalProviderConfig: {
      findUnique: async ({ where }: { where: { provider: string } }) => mocks.rows.get(where.provider) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        mocks.rows.set(data.provider as string, { ...data, updatedAt: new Date() });
      },
      update: async ({ where, data }: { where: { provider: string; updatedAt: Date }; data: Record<string, unknown> }) => {
        const row = mocks.rows.get(where.provider);
        if (!row || +(row.updatedAt as Date) !== +where.updatedAt) throw recordNotFound;
        mocks.rows.set(where.provider, { ...row, ...data, updatedAt: new Date(+(row.updatedAt as Date) + 1) });
        return { provider: where.provider };
      },
    },
    externalUserIdentity: {
      findMany: async ({ where }: { where: { companyUuid: string } }) => mocks.identities.filter(row => row.companyUuid === where.companyUuid),
      deleteMany: async ({ where }: { where: { userUuid: { in: string[] } } }) => {
        mocks.identities = mocks.identities.filter(row => !where.userUuid.in.includes(row.userUuid));
      },
      create: async ({ data }: { data: (typeof mocks.identities)[number] }) => { mocks.identities.push(data); },
    },
    company: { findMany: async () => mocks.companies },
    externalConnectionLock: { findUnique: async () => mocks.connection },
    user: {
      findMany: async ({ where: { uuid, ...where } }: { where: Record<string, unknown> & { uuid?: { in: string[] } } }) =>
        [...[...mocks.users].map(id => ({ ...person, uuid: id, email: `${id}@example.com` })), ...mocks.directory]
          .filter(row => (!uuid || uuid.in.includes(row.uuid as string)) && Object.entries(where).every(([key, value]) => (row as Record<string, unknown>)[key] === value)),
    },
  };
  db.$transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  return { prisma: db };
});

import { GET as GET_CONFIG, PUT as PUT_CONFIG } from "@/app/api/external-comms/config/[provider]/route";
import { GET as GET_MAPPABLE } from "@/app/api/external-comms/config/[provider]/users/route";
import { SlackTokenRejected } from "../../providers/slack/adapter";
import { ConfigReloadError, problemTemplates, type ProblemRef } from "../problems";
import { slackModule } from "../../providers/slack";
import { providerCompanyUuid } from "../../registry";
import { currentValues, resetSettings, savedCompanyUuid } from "../../settings";
import { loadProviderSettings } from "../service";
import { SocketWatchdog } from "../../watchdog";
import { validateField } from "../schema";
import { SLACK_FIELDS, slackCommonSettings, slackProblem, slackTokens } from "../../providers/slack/settings";

const slackSettings = () => {
  const values = currentValues(slackModule);
  return { ...slackCommonSettings(values), ...slackTokens(values) };
};

const KEY = randomBytes(32).toString("base64");
const company = "11111111-1111-4111-8111-111111111111";
const user = "22222222-2222-4222-8222-222222222222";
const admin = { type: "user", companyUuid: company, actorUuid: "admin-1", workspaceAdmin: true };
const params = { params: Promise.resolve({ provider: "slack" }) };
const url = "http://localhost/api/external-comms/config/slack";
const BOT = "xoxb-bot-secret-1";
const APP = "xapp-app-secret-1";

// The English message a client would build from a code and its parameters.
const english = ({ code, params = {} }: ProblemRef) => problemTemplates.get(code)?.replace(/\{(\w+)\}/g, (_, name) => String(params[name]));

// Every error any test here provokes must carry a declared code that matches its English message, for the request and for each field.
const checked = (handler: typeof GET_CONFIG): typeof GET_CONFIG => async (request, context) => {
  const res = await handler(request, context);
  if (res.status < 400) return res;
  const { message, details } = (await res.clone().json()).error;
  expect(english(details.problem)).toBe(message);
  expect(Object.fromEntries(Object.entries(details.problems ?? {}).map(([key, problem]) => [key, english(problem as ProblemRef)]))).toEqual(details.errors ?? {});
  return res;
};
const GET = checked(GET_CONFIG);
const PUT = checked(PUT_CONFIG);
const GET_USERS = checked(GET_MAPPABLE);

const get = () => GET(new NextRequest(url), params);
const put = (fields: Record<string, unknown>) => PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ fields }) }), params);
const field = async (res: Response, key: string) => ((await res.json()).data.fields as { key: string }[]).find(f => f.key === key) as Record<string, unknown>;
const stored = () => JSON.stringify(mocks.rows.get("slack") ?? null);
const ENV = ["EXTERNAL_COMMS_SLACK_ENABLED", "SLACK_APP_TOKEN", "SLACK_BOT_TOKEN", "EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", "EXTERNAL_COMMS_SLACK_OPS_ENTITY",
  "EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY", "EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", "EXTERNAL_COMMS_SLACK_COMPANY_UUID", "CHORUS_SECRETS_KEY"];

beforeEach(() => {
  for (const name of ENV) vi.stubEnv(name, undefined);
  vi.stubEnv("CHORUS_SECRETS_KEY", KEY);
  mocks.getAuthContext.mockResolvedValue(admin);
  mocks.verify.mockResolvedValue(undefined);
  mocks.rows.clear();
  mocks.identities = [];
  mocks.users = new Set([user]);
  mocks.directory = [];
  mocks.companies = [{ uuid: company }];
  mocks.served = undefined;
  mocks.targets = new Set();
  mocks.connection = null;
  resetSettings("slack");
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("schema", () => {
  it("covers every editable item", () => {
    expect(SLACK_FIELDS.map(f => f.key)).toEqual(expect.arrayContaining([
      "enabled", "defaultDmEntity", "opsEntity", "subscriptionWindow", "watchdogErrorWindow", "watchdogErrorStorm",
      "watchdogShortSession", "watchdogShortSessionLimit", "watchdogRetryMin", "watchdogRetryMax", "identityMap", "appToken", "botToken",
    ]));
  });
});

describe("view metadata", () => {
  it("carries what the settings page needs to render each field", async () => {
    const view = (await (await get()).json()).data;
    expect(view.fields.every((f: { section?: string }) => f.section?.startsWith("integrations.slack.sections."))).toBe(true);
    const byKey = (key: string) => view.fields.find((f: { key: string }) => f.key === key);
    expect(byKey("appToken")).toEqual(expect.objectContaining({ envVar: "SLACK_APP_TOKEN" }));
    expect(byKey("watchdogErrorStorm")).toEqual(expect.objectContaining({ min: 1, max: 1_000 }));
    expect(byKey("identityMap")).toEqual(expect.objectContaining({ mapValue: "user" }));
  });

  it("names who saved last, and nobody before the first save", async () => {
    mocks.users.add("admin-1");
    expect((await (await get()).json()).data.updatedByName).toBeNull();
    expect((await (await put({ watchdogErrorStorm: 7 })).json()).data.updatedByName).toBe("admin-1@example.com");
  });

  it("rejects a save based on settings that were changed since they were read", async () => {
    const putAt = (updatedAt: unknown, fields: Record<string, unknown>) => PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ fields, updatedAt }) }), params);
    const first = await putAt(null, { watchdogErrorStorm: 7 });
    expect(first.status).toBe(200);
    const readAt = (await first.json()).data.updatedAt;
    expect((await putAt(readAt, { watchdogErrorStorm: 8 })).status).toBe(200);
    const stale = await putAt(readAt, { identityMap: {} });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.code).toBe("CONFLICT");
    expect((await putAt(null, { watchdogErrorStorm: 9 })).status).toBe(409);
    expect(await field(await get(), "watchdogErrorStorm")).toEqual(expect.objectContaining({ value: 8 }));
  });

  it("lists every active user of the workspace for the mapping, however they sign in", async () => {
    mocks.users.clear();
    const row = { companyUuid: company, status: "active", deletedAt: null, name: null, username: null, email: null, localEmail: null };
    mocks.directory = [
      { ...row, uuid: "local", authType: "local", username: "ann", localEmail: "ann@example.com", passwordHash: "hash" },
      { ...row, uuid: "oidc", authType: "oidc", name: "Olga", email: "olga@example.com" },
      { ...row, uuid: "unnamed", authType: "oidc", name: "", email: "un@example.com" },
      { ...row, uuid: "off", status: "disabled" }, { ...row, uuid: "gone", deletedAt: new Date() }, { ...row, uuid: "other", companyUuid: "other-company" },
    ];
    const list = () => GET_USERS(new NextRequest(`${url}/users`), params);
    const res = await list();
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect((await res.json()).data).toEqual([
      { uuid: "local", name: "ann", email: "ann@example.com" },
      { uuid: "oidc", name: "Olga", email: "olga@example.com" },
      { uuid: "unnamed", name: null, email: "un@example.com" },
    ]);
    mocks.getAuthContext.mockResolvedValue({ ...admin, workspaceAdmin: false });
    expect((await list()).status).toBe(403);
    mocks.getAuthContext.mockResolvedValue(admin);
    mocks.served = "other-company";
    expect((await list()).status).toBe(403);
    mocks.getAuthContext.mockResolvedValue(null);
    expect((await list()).status).toBe(401);
  });

  it("saves a mapping only to a user the list offers", async () => {
    const row = { companyUuid: company, status: "active", deletedAt: null };
    const [oidc, off, gone, other] = ["a", "b", "c", "d"].map(digit => `${digit.repeat(8)}-1111-4111-8111-111111111111`);
    mocks.directory = [
      { ...row, uuid: oidc, authType: "oidc" }, { ...row, uuid: off, status: "disabled" },
      { ...row, uuid: gone, deletedAt: new Date() }, { ...row, uuid: other, companyUuid: "other-company" },
    ];
    for (const uuid of [off, gone, other]) {
      const res = await put({ identityMap: { U0ABC123: uuid } });
      expect(res.status).toBe(422);
      expect((await res.json()).error.details.errors.identityMap).toContain("is not an active user in this workspace");
    }
    expect((await put({ identityMap: { U0ABC123: oidc } })).status).toBe(200);
  });

  it("does not echo a token pasted into the identity map", async () => {
    const res = await put({ identityMap: { [BOT]: user } });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain(BOT);
    expect(await (await put({ identityMap: { [BOT]: 1 } })).text()).not.toContain(BOT);
  });

  it("reports the connection only from a fresh heartbeat of an enabled provider", async () => {
    const connection = async () => (await (await get()).json()).data.connection;
    mocks.connection = { inboundConnected: true, inboundUpdatedAt: new Date() };
    expect(await connection()).toBe("disabled");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
    expect(await connection()).toBe("connected");
    mocks.connection = { inboundConnected: true, inboundUpdatedAt: new Date(Date.now() - 60_000) };
    expect(await connection()).toBe("disconnected");
    mocks.connection = null;
    expect(await connection()).toBe("disconnected");
  });
});

describe("secrets", () => {
  it("encrypts at rest with AES-GCM under CHORUS_SECRETS_KEY and never returns the value", async () => {
    const res = await put({ botToken: BOT, appToken: APP });
    expect(res.status).toBe(200);
    expect(await res.clone().text()).not.toContain("secret-1");
    expect(await field(res.clone(), "botToken")).toEqual(expect.objectContaining({ isSet: true, source: "stored" }));
    expect(await field(res, "botToken")).not.toHaveProperty("value");

    const row = mocks.rows.get("slack")!;
    expect(stored()).not.toContain("secret-1");
    const ciphertext = (row.secrets as Record<string, string>).botToken;
    expect(ciphertext.startsWith("v1:")).toBe(true);
    expect(decryptSecret(ciphertext, secretAad("external-provider-config", "slack", "botToken"), "CHORUS_SECRETS_KEY")).toBe(BOT);
    expect(await (await get()).text()).not.toContain("secret-1");
  });

  it("returns 409, stores nothing and reports secretsWritable=false when the key is unset", async () => {
    vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
    const view = (await (await get()).json()).data;
    expect(view.secretsWritable).toBe(false);

    const res = await put({ botToken: BOT });
    expect(res.status).toBe(409);
    expect((await res.json()).error.details.errors.botToken).toContain("CHORUS_SECRETS_KEY");
    expect(mocks.rows.size).toBe(0);
    expect(stored()).not.toContain("xoxb");
  });

  it("still lets an admin clear a stored secret and keeps env-supplied tokens working without the key", async () => {
    await put({ botToken: BOT });
    vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
    vi.stubEnv("SLACK_APP_TOKEN", APP);
    expect((await put({ botToken: null })).status).toBe(200);
    expect((mocks.rows.get("slack")!.secrets as object)).toEqual({});
    expect(await field(await get(), "appToken")).toEqual(expect.objectContaining({ isSet: true, source: "env" }));
  });

  it("refuses to clear a token that Slack still needs, with or without the key, and clears it once Slack is turned off in the same save", async () => {
    await put({ enabled: true, adminUserId: "UADMIN1", botToken: BOT, appToken: APP });
    const before = stored();
    for (const key of [KEY, undefined]) {
      vi.stubEnv("CHORUS_SECRETS_KEY", key);
      const res = await put({ botToken: null });
      expect(res.status).toBe(422);
      expect((await res.json()).error.details.problems).toEqual({ botToken: { code: "slack.required" } });
      expect(stored()).toBe(before);
    }
    expect(await field(await get(), "botToken")).toEqual(expect.objectContaining({ isSet: true, source: "stored" }));

    expect((await put({ enabled: false, botToken: null })).status).toBe(200);
    expect(Object.keys(mocks.rows.get("slack")!.secrets as object)).toEqual(["appToken"]);
    expect(await field(await get(), "botToken")).toEqual(expect.objectContaining({ isSet: false, source: "default" }));
  });

  it("rejects a secret with the wrong shape without echoing it", async () => {
    const res = await put({ botToken: "not-a-token" });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("not-a-token");
  });
});

describe("env precedence", () => {
  it("reports source per field and lets env override a stored value", async () => {
    mocks.targets.add(`${company}:${user}`);
    await put({ opsEntity: `task:${user}`, watchdogErrorStorm: 7 });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${user}`);
    const res = await get();
    expect(await field(res.clone(), "opsEntity")).toEqual(expect.objectContaining({ value: `idea:${user}`, source: "env", readOnly: true }));
    expect(await field(res.clone(), "watchdogErrorStorm")).toEqual(expect.objectContaining({ value: 7, source: "stored" }));
    expect(await field(res, "watchdogRetryMax")).toEqual(expect.objectContaining({ value: 60_000, source: "default" }));
  });

  it("rejects a PUT to an env-set field with 409 and changes nothing", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SLACK_OPS_ENTITY", `idea:${user}`);
    const res = await put({ opsEntity: `task:${user}`, watchdogErrorStorm: 3 });
    expect(res.status).toBe(409);
    expect((await res.json()).error.details.errors.opsEntity).toContain("EXTERNAL_COMMS_SLACK_OPS_ENTITY");
    expect(mocks.rows.size).toBe(0);
  });
});

describe("access", () => {
  it.each([
    ["a non-admin user", { ...admin, workspaceAdmin: false }],
    ["an agent", { type: "agent", companyUuid: company, actorUuid: "agent-1", permissions: ["project:admin"] }],
  ])("rejects GET and PUT from %s", async (_name, auth) => {
    mocks.getAuthContext.mockResolvedValue(auth);
    expect((await get()).status).toBe(403);
    expect((await put({ watchdogErrorStorm: 3 })).status).toBe(403);
    expect(mocks.rows.size).toBe(0);
  });

  it("rejects unauthenticated requests and another workspace's admin", async () => {
    mocks.getAuthContext.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    mocks.getAuthContext.mockResolvedValue(admin);
    await put({ watchdogErrorStorm: 3 });
    mocks.getAuthContext.mockResolvedValue({ ...admin, companyUuid: "other" });
    expect((await get()).status).toBe(403);
  });

  it("returns 404 for an unknown provider", async () => {
    const res = await GET(new NextRequest(url), { params: Promise.resolve({ provider: "nope" }) });
    expect(res.status).toBe(404);
  });
});

describe("hot reload", () => {
  it("applies a changed watchdog threshold to the running watchdog without a restart", async () => {
    let connects = 0;
    let lifecycle!: { connected(): void; error(e: unknown): void };
    const connection = { connect: async (l: typeof lifecycle) => { connects++; lifecycle = l; l.connected(); }, disconnect: async () => {} };
    const watchdog = new SocketWatchdog(connection as never, () => {}, () => {}, "starting", () => slackSettings().watchdog);
    await watchdog.tick(Date.now());
    expect(connects).toBe(1);

    for (let i = 0; i < 3; i++) lifecycle.error(new Error("boom"));
    await watchdog.tick(Date.now() + 1);
    expect(connects).toBe(1); // default storm threshold is 20

    expect((await put({ watchdogErrorStorm: 3 })).status).toBe(200);
    expect(slackSettings().watchdog.errorStormCount).toBe(3);
    expect(mocks.startExternalComms).toHaveBeenCalled();

    lifecycle.error(new Error("boom"));
    await watchdog.tick(Date.now() + 2);
    expect(connects).toBe(2); // the new threshold rebuilt the connection
  });

  it("does not touch stored subscriptions when it reloads", async () => {
    const { SlackProvider } = await import("../../providers/slack/adapter");
    const subscriptions: unknown[] = [{ channel: "C1", thread: "1.1" }, { channel: "C2", thread: "2.2" }];
    const provider = new SlackProvider({ appToken: APP, botToken: BOT, subscribe: async request => { subscriptions.push(request); } });
    const before = subscriptions.length;
    expect((await put({ botToken: "xoxb-rotated", appToken: "xapp-rotated", enabled: true, adminUserId: "UADMIN1" })).status).toBe(200);
    provider.configure({ appToken: "xapp-rotated", botToken: "xoxb-rotated" });
    expect(subscriptions).toHaveLength(before);
    expect(slackSettings()).toEqual(expect.objectContaining({ enabled: true, botToken: "xoxb-rotated" }));
  });

  it("verifies changed tokens before swapping and keeps the old config when Slack rejects them", async () => {
    await put({ watchdogErrorStorm: 5 });
    const before = stored();
    const settings = slackSettings();
    mocks.verify.mockRejectedValueOnce(new SlackTokenRejected("botToken"));
    const res = await put({ enabled: true, adminUserId: "UADMIN1", botToken: BOT, appToken: APP });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.errors.botToken).toBe("Slack rejected the bot token");
    expect(stored()).toBe(before);
    expect(slackSettings()).toEqual(settings);
  });

  it("still names the rejected token after another bundle has loaded its own copy of the providers", async () => {
    vi.resetModules();
    expect((await import("../problems")).ConfigReloadError).not.toBe(ConfigReloadError);
    await import("../../registry");
    mocks.verify.mockRejectedValueOnce(new SlackTokenRejected("botToken"));
    const res = await put({ enabled: true, botToken: BOT, appToken: APP, adminUserId: "U0ADMIN" });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.errors).toEqual({ botToken: "Slack rejected the bot token" });
  });

  it("keeps the old config when saving fails after a successful prepare", async () => {
    await put({ watchdogErrorStorm: 5 });
    const row = mocks.rows.get("slack")!;
    // Another instance saved between our read and write.
    const { prisma } = await import("@/lib/prisma");
    const original = prisma.externalProviderConfig.update;
    prisma.externalProviderConfig.update = (async () => { throw recordNotFound; }) as never;
    try {
      const res = await put({ watchdogErrorStorm: 9 });
      expect(res.status).toBe(409);
    } finally {
      prisma.externalProviderConfig.update = original;
    }
    expect(mocks.rows.get("slack")).toEqual(row);
    expect(slackSettings().watchdog.errorStormCount).toBe(5);
  });
});

describe("validation", () => {
  it("rejects wrong types and out-of-range values with per-field errors and applies nothing", async () => {
    await put({ watchdogErrorStorm: 5 });
    const before = stored();
    const res = await put({ watchdogErrorStorm: "many", subscriptionWindow: 5, opsEntity: "somewhere", enabled: "yes" });
    expect(res.status).toBe(422);
    const errors = (await res.json()).error.details.errors;
    expect(Object.keys(errors).sort()).toEqual(["enabled", "opsEntity", "subscriptionWindow", "watchdogErrorStorm"]);
    expect(stored()).toBe(before);
    expect(slackSettings().watchdog.errorStormCount).toBe(5);
  });

  it("rejects an unknown field without echoing its name", async () => {
    const res = await put({ [BOT]: "botToken" });
    expect(res.status).toBe(422);
    const text = await res.text();
    expect(JSON.parse(text).error.details.errors).toEqual({ fields: "Unknown field" });
    expect(text).not.toContain(BOT);
  });

  it("rejects a token that is not a valid header value", async () => {
    const res = await put({ botToken: `${BOT}\u0000` });
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.errors.botToken).toBe("Bot tokens start with xoxb-");
  });

  it("requires tokens and an admin user while enabled, and a retry range that makes sense", async () => {
    const enable = await put({ enabled: true });
    expect(enable.status).toBe(422);
    expect(Object.keys((await enable.json()).error.details.errors).sort()).toEqual(["adminUserId", "appToken", "botToken"]);
    const retry = await put({ watchdogRetryMin: 30_000, watchdogRetryMax: 10_000 });
    expect((await retry.json()).error.details.errors).toHaveProperty("watchdogRetryMax");
  });

  it("requires a non-empty body", async () => {
    expect((await put({})).status).toBe(422);
  });
});

describe("identity map", () => {
  it("writes the existing identity table and reads it back", async () => {
    const res = await put({ identityMap: { U0ABC123: user } });
    expect(res.status).toBe(200);
    expect(mocks.identities).toEqual([{ provider: "slack", companyUuid: company, userUuid: user, externalUser: "U0ABC123" }]);
    expect(await field(await get(), "identityMap")).toEqual(expect.objectContaining({ value: { U0ABC123: user } }));
    expect((await put({ identityMap: {} })).status).toBe(200);
    expect(mocks.identities).toEqual([]);
  });

  it("rejects users that are not active in the workspace", async () => {
    const res = await put({ identityMap: { U0ABC123: "33333333-3333-4333-8333-333333333333" } });
    expect(res.status).toBe(422);
    expect(mocks.identities).toEqual([]);
  });
});

describe("workspace binding", () => {
  it("refuses an unbound integration in a multi-company deployment instead of letting the first admin claim it", async () => {
    mocks.companies = [{ uuid: company }, { uuid: "other" }];
    expect((await get()).status).toBe(403);
    expect((await put({ watchdogErrorStorm: 3 })).status).toBe(403);
    expect(mocks.rows.size).toBe(0);
  });

  it("binds to the workspace Slack already serves, and to the env company when set", async () => {
    mocks.companies = [{ uuid: company }, { uuid: "other" }];
    mocks.served = "other";
    expect((await get()).status).toBe(403);
    mocks.served = company;
    expect((await get()).status).toBe(200);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", "other");
    expect((await get()).status).toBe(403);
  });

  it("rejects a default DM or ops entity that is not in the saving workspace", async () => {
    const own = "44444444-4444-4444-8444-444444444444";
    const foreign = "55555555-5555-4555-8555-555555555555";
    mocks.targets = new Set([`${company}:${own}`, `other:${foreign}`]);
    const bad = await put({ defaultDmEntity: `task:${foreign}`, opsEntity: `idea:${own}` });
    expect(bad.status).toBe(422);
    expect(Object.keys((await bad.json()).error.details.errors)).toEqual(["defaultDmEntity"]);
    expect(mocks.rows.size).toBe(0);
    expect((await put({ defaultDmEntity: `task:${own}` })).status).toBe(200);
  });
});

describe("edge cases", () => {
  it("clears the identity map with null instead of failing", async () => {
    await put({ identityMap: { U0ABC123: user } });
    expect((await put({ identityMap: null })).status).toBe(200);
    expect(mocks.identities).toEqual([]);
  });

  it("keeps non-secret fields editable when stored secrets cannot be decrypted", async () => {
    await put({ botToken: BOT, appToken: APP, enabled: true, adminUserId: "UADMIN1" });
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    const res = await put({ watchdogErrorStorm: 6 });
    expect(res.status).toBe(200);
    expect(await field(await get(), "botToken")).toEqual(expect.objectContaining({ isSet: true, source: "stored" }));
    expect(slackSettings().watchdog.errorStormCount).toBe(6);
    expect(slackSettings().botToken).toBeUndefined();
  });

  it("reports an unreachable Slack as a general reload failure, not a rejected token", async () => {
    mocks.verify.mockRejectedValueOnce(new Error("socket hang up"));
    const res = await put({ enabled: true, adminUserId: "UADMIN1", botToken: BOT, appToken: APP });
    expect(res.status).toBe(422);
    const body = (await res.json()).error;
    expect(body.message).toBe("Could not reach Slack to verify the tokens");
    expect(body.details.errors).toEqual({});
    expect(new ConfigReloadError(slackProblem("unreachable")).fields).toEqual({});
  });

  it("caps string, secret and map sizes", async () => {
    expect((await put({ adminUserId: `U${"A".repeat(600)}` })).status).toBe(422);
    expect((await put({ botToken: `xoxb-${"a".repeat(600)}` })).status).toBe(422);
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`U${i}AAA`, user]));
    expect((await put({ identityMap: many })).status).toBe(422);
  });

  it("still answers 200 when applying the saved config fails after the save", async () => {
    mocks.startExternalComms.mockImplementationOnce(() => { throw new Error("start failed"); });
    expect((await put({ watchdogErrorStorm: 8 })).status).toBe(200);
    expect((mocks.rows.get("slack")!.values as Record<string, unknown>).watchdogErrorStorm).toBe(8);
    // Settings the runner could not start with are not left active.
    expect(slackSettings().watchdog.errorStormCount).toBe(20);
  });
});

describe("review follow-ups", () => {
  it("does not let enabled=true pass on tokens that cannot be decrypted", async () => {
    await put({ botToken: BOT, appToken: APP, adminUserId: "UADMIN1" });
    vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
    const res = await put({ enabled: true });
    expect(res.status).toBe(422);
    expect(Object.keys((await res.json()).error.details.errors).sort()).toEqual(["appToken", "botToken"]);
  });

  it("answers 422 for a __proto__ field instead of failing", async () => {
    const res = await PUT(new NextRequest(url, { method: "PUT", body: '{"fields":{"__proto__":1}}' }), params);
    expect(res.status).toBe(422);
  });

  it("gives the same 403 for a workspace that is bound elsewhere and one that is unbound", async () => {
    mocks.companies = [{ uuid: company }, { uuid: "other" }];
    const unbound = await (await get()).json();
    mocks.served = "other";
    const bound = await (await get()).json();
    expect(unbound.error.message).toBe(bound.error.message);
  });

  it("does not start from another workspace's saved row", async () => {
    mocks.targets.add(`${company}:${user}`);
    await put({ watchdogErrorStorm: 5 });
    mocks.getAuthContext.mockResolvedValue({ ...admin, companyUuid: "other" });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", "other");
    const res = await get();
    expect(await field(res, "watchdogErrorStorm")).toEqual(expect.objectContaining({ value: 20, source: "default" }));
  });

  it("ignores a stored entity that is not in the row's workspace when loading at boot", async () => {
    const own = "44444444-4444-4444-8444-444444444444";
    const foreign = "55555555-5555-4555-8555-555555555555";
    mocks.targets = new Set([`${company}:${own}`]);
    await put({ opsEntity: `task:${own}` });
    const row = mocks.rows.get("slack")!;
    mocks.rows.set("slack", { ...row, values: { ...(row.values as object), defaultDmEntity: `task:${foreign}` } });
    const loaded = slackCommonSettings((await loadProviderSettings(slackModule))!.values);
    expect(loaded.defaultDmEntity).toBeUndefined();
    expect(loaded.opsEntity).toBe(`task:${own}`);
  });

  it("still checks cross-field rules when an unrelated field already has an error", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", "abc");
    const res = await put({ enabled: true });
    expect(res.status).toBe(422);
    expect(Object.keys((await res.json()).error.details.errors)).toEqual(expect.arrayContaining(["appToken", "botToken", "adminUserId"]));
    expect(mocks.rows.size).toBe(0);
  });

  it("lets an unrelated edit through despite a pre-existing error it did not cause", async () => {
    vi.stubEnv("EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", "abc");
    expect((await put({ watchdogErrorStorm: 6 })).status).toBe(200);
  });

  it("does not apply a row saved for a workspace the deployment is no longer bound to", async () => {
    await put({ watchdogErrorStorm: 5 });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", "other");
    const loaded = await loadProviderSettings(slackModule);
    expect(slackCommonSettings(loaded!.values).watchdog.errorStormCount).toBe(20);
    // The sync loop keys on the saved row, so an ignored row is not re-read every tick.
    expect(loaded?.updatedAt).toBe(+(mocks.rows.get("slack")!.updatedAt as Date));
  });

  it("carries the saved row's workspace into the running settings, with env still winning", async () => {
    expect((await put({ watchdogErrorStorm: 5 })).status).toBe(200);
    expect(savedCompanyUuid("slack")).toBe(company);
    expect(providerCompanyUuid("slack")).toBe(company);
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", "env-company");
    expect(providerCompanyUuid("slack")).toBe("env-company");
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", undefined);
    mocks.rows.set("slack", { ...mocks.rows.get("slack")!, companyUuid: company });
    expect((await loadProviderSettings(slackModule))?.companyUuid).toBe(company);
  });

  it("replaces a row saved for another workspace after the deployer rebinds, carrying none of its data", async () => {
    mocks.targets.add(`${company}:${user}`);
    await put({ opsEntity: `task:${user}`, botToken: BOT, appToken: APP, watchdogErrorStorm: 5 });
    vi.stubEnv("EXTERNAL_COMMS_SLACK_COMPANY_UUID", "other");
    mocks.getAuthContext.mockResolvedValue({ ...admin, companyUuid: "other" });
    expect((await put({ watchdogErrorStorm: 7 })).status).toBe(200);
    const row = mocks.rows.get("slack")!;
    expect(row.companyUuid).toBe("other");
    expect(row.values).toEqual({ watchdogErrorStorm: 7 });
    expect(row.secrets).toEqual({});
  });
});

describe("problem codes", () => {
  const problems = async (res: Response) => {
    const { details } = (await res.json()).error;
    return { problem: details.problem, fields: details.problems };
  };
  const other = "33333333-3333-4333-8333-333333333333";

  it.each<[string, Record<string, unknown>, ProblemRef]>([
    ["enabled", { enabled: "yes" }, { code: "notBoolean" }],
    ["opsEntity", { opsEntity: 1 }, { code: "notString" }],
    ["opsEntity", { opsEntity: "x".repeat(513) }, { code: "tooLong", params: { max: 512 } }],
    ["opsEntity", { opsEntity: "somewhere" }, { code: "slack.entityFormat" }],
    ["opsEntity", { opsEntity: `task:${other}` }, { code: "slack.entityMissing" }],
    ["adminUserId", { adminUserId: "bill" }, { code: "slack.memberFormat" }],
    ["adminUserId", { enabled: true, botToken: BOT, appToken: APP }, { code: "slack.required" }],
    ["watchdogErrorStorm", { watchdogErrorStorm: "many" }, { code: "notNumber" }],
    ["watchdogErrorStorm", { watchdogErrorStorm: 1.5 }, { code: "wholeNumber" }],
    ["watchdogErrorStorm", { watchdogErrorStorm: 0 }, { code: "tooSmall", params: { min: 1 } }],
    ["watchdogErrorStorm", { watchdogErrorStorm: 1_001 }, { code: "tooLarge", params: { max: 1_000 } }],
    ["watchdogRetryMax", { watchdogRetryMin: 30_000, watchdogRetryMax: 10_000 }, { code: "slack.retryOrder" }],
    ["botToken", { botToken: " " }, { code: "empty" }],
    ["botToken", { botToken: "x" }, { code: "slack.botTokenFormat" }],
    ["appToken", { appToken: "x" }, { code: "slack.appTokenFormat" }],
    ["identityMap", { identityMap: [] }, { code: "notObject" }],
    ["identityMap", { identityMap: { bad: user } }, { code: "slack.memberFormat" }],
    ["identityMap", { identityMap: { ["U".repeat(513)]: user } }, { code: "keyTooLong" }],
    ["identityMap", { identityMap: { U0ABC123: 1 } }, { code: "valueNotString", params: { key: "U0ABC123" } }],
    ["identityMap", { identityMap: { U0ABC123: "bill" } }, { code: "invalidValue", params: { key: "U0ABC123" } }],
    ["identityMap", { identityMap: { U0ABC123: user, U0ABC124: user } }, { code: "slack.userMappedTwice" }],
    ["identityMap", { identityMap: { U0ABC123: other } }, { code: "slack.userInactive", params: { user: other } }],
    ["identityMap", { identityMap: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`U${i}AAA`, user])) }, { code: "tooManyEntries", params: { max: 500 } }],
  ])("reports %s problems by code (case %#)", async (key, fields, expected) => {
    expect(await problems(await put(fields))).toEqual({ problem: { code: "invalidConfig" }, fields: { [key]: expected } });
  });

  it("reports whole-request problems by code", async () => {
    const send = (body: string) => PUT(new NextRequest(url, { method: "PUT", body }), params);
    expect(await problems(await send("{"))).toEqual({ problem: { code: "invalidJson" } });
    expect(await problems(await put({}))).toEqual({ problem: { code: "noChanges" }, fields: { fields: { code: "emptyObject" } } });
    expect(await problems(await put({ nope: 1 }))).toEqual({ problem: { code: "unknownField" }, fields: { fields: { code: "unknownField" } } });
    expect(await problems(await send(JSON.stringify({ fields: { enabled: true }, updatedAt: "old" })))).toEqual({ problem: { code: "conflict" } });
    expect(await problems(await GET(new NextRequest(url), { params: Promise.resolve({ provider: "nope" }) }))).toEqual({ problem: { code: "unknownProvider" } });

    vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
    expect(await problems(await put({ enabled: true }))).toEqual({
      problem: { code: "envOverride" }, fields: { enabled: { code: "envSet", params: { name: "EXTERNAL_COMMS_SLACK_ENABLED" } } },
    });
    vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
    expect(await problems(await put({ botToken: BOT }))).toEqual({ problem: { code: "secretsUnavailable" }, fields: { botToken: { code: "secretsKeyMissing" } } });

    mocks.served = "other";
    expect(await problems(await get())).toEqual({ problem: { code: "notAvailable" } });
    mocks.getAuthContext.mockResolvedValue({ ...admin, workspaceAdmin: false });
    expect(await problems(await get())).toEqual({ problem: { code: "adminRequired" } });
    mocks.getAuthContext.mockResolvedValue(null);
    for (const res of [await get(), await put({ enabled: true }), await GET_USERS(new NextRequest(`${url}/users`), params)]) {
      expect(res.status).toBe(401);
      expect(await problems(res)).toEqual({ problem: { code: "unauthenticated" } });
    }
  });

  it("reports token checks by code", async () => {
    const enable = () => put({ enabled: true, adminUserId: "UADMIN1", botToken: BOT, appToken: APP });
    for (const key of ["botToken", "appToken"] as const) {
      mocks.verify.mockRejectedValueOnce(new SlackTokenRejected(key));
      const rejected = { code: `slack.${key}Rejected` };
      expect(await problems(await enable())).toEqual({ problem: rejected, fields: { [key]: rejected } });
    }
    mocks.verify.mockRejectedValueOnce(new Error("socket hang up"));
    expect(await problems(await enable())).toEqual({ problem: { code: "slack.unreachable" }, fields: {} });
  });

  it("never repeats a token pasted into any field, map key, map value or field name", async () => {
    // Too long to be accepted by the token fields themselves.
    const token = `xoxb-${"s3cr3t".repeat(100)}`;
    const bodies = [{ [token]: 1 }, ...SLACK_FIELDS.flatMap(({ key }) => [{ [key]: token }, { [key]: { [token]: user } }, { [key]: { U0ABC123: token } }, { [key]: [token] }])];
    for (const short of [token, "xoxb-s3cr3t\n"]) {
      for (const body of bodies) {
        const res = await PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ fields: body }).replaceAll(token, JSON.stringify(short).slice(1, -1)) }), params);
        expect(res.status).toBe(422);
        expect(await res.text()).not.toContain("s3cr3t");
      }
    }
  });

  it("does not name a map key that no pattern has accepted", () => {
    const map = { key: "map", type: "map", labelKey: "", helpKey: "", valuePattern: /^ok$/ } as const;
    for (const entry of [1, "bad"]) expect(JSON.stringify(validateField(map, { [BOT]: entry }))).not.toContain(BOT);
  });

  // Codes can only be made by defineProblems, which records them, so this covers every code the API can return.
  it.each(Object.entries({ en, zh, ja, ko }))("has a string for every code in %s", (locale, messages) => {
    expect(problemTemplates.size).toBeGreaterThan(30);
    const t = createTranslator({ locale, messages, namespace: "integrations", onError: error => { throw error; } }) as unknown as (key: string, values: Record<string, string>) => string;
    for (const [code, template] of problemTemplates) {
      const names = [...template.matchAll(/\{(\w+)\}/g)].map(match => match[1]);
      const text = t(`serverErrors.${code}`, Object.fromEntries(names.map(name => [name, `<${name}>`])));
      for (const name of names) expect(text, code).toContain(`<${name}>`);
      // Callers may match the English text, so rewording a template has to be deliberate.
      if (locale === "en") expect(text, code).toBe(template.replace(/\{(\w+)\}/g, "<$1>"));
    }
  });
});
