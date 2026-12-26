import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalChannelProvider, ExternalProviderModule, ProviderLifecycle } from "../provider";
import { slackPlatform } from "../providers/slack/platform";

type Row = { provider: string; companyUuid: string; values: Record<string, unknown>; secrets: Record<string, string>; updatedByUuid: string; updatedAt: Date };

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  rows: new Map<string, Row>(),
  companies: [] as string[],
  // Every line the server writes to its log, as pino serializes it.
  log: [] as string[],
  waiting: new Set<() => void>(),
}));

vi.mock("node:timers/promises", () => ({
  setTimeout: (_duration: number, _value: unknown, { signal }: { signal?: AbortSignal } = {}) =>
    new Promise<void>(resolve => {
      if (signal?.aborted) return resolve();
      mocks.waiting.add(resolve);
      signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
}));
vi.mock("@/lib/logger", async () => {
  const { default: pino } = await import("pino");
  const logger = pino({ level: "debug" }, { write: (line: string) => { mocks.log.push(line); } });
  return { default: logger, createRequestLogger: (context: object) => logger.child(context) };
});
vi.mock("@/lib/auth", () => ({ getAuthContext: mocks.auth }));
vi.mock("@/lib/uuid-resolver", () => ({ batchResolveActorIdentities: async () => new Map() }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    externalProviderConfig: {
      findUnique: async ({ where }: { where: { provider: string } }) => mocks.rows.get(where.provider) ?? null,
      create: async ({ data }: { data: Row }) => { mocks.rows.set(data.provider, { ...data, updatedAt: new Date() }); },
      update: async ({ where, data }: { where: { provider: string }; data: Partial<Row> }) => {
        const row = mocks.rows.get(where.provider)!;
        mocks.rows.set(where.provider, { ...row, ...data, updatedAt: new Date(+row.updatedAt + 1) });
        return { provider: where.provider };
      },
    },
    company: { findMany: async () => mocks.companies.map(uuid => ({ uuid })) },
    user: { findMany: async () => [] },
  };
  db.$transaction = async (fn: (tx: unknown) => unknown) => fn(db);
  return { prisma: db };
});
vi.mock("../providers", () => ({ providerModules: [] }));
vi.mock("../connection-lock", () => ({
  acquireExternalConnectionLock: async () =>
    ({ signal: new AbortController().signal, check: async () => {}, publishHealth: async () => {}, close: async () => {} }),
}));
vi.mock("../health", () => ({
  HEALTH_HEARTBEAT_MS: 10_000, flushHealthNotice: async () => {}, recordOutbound: async () => {}, isProviderConnected: async () => false,
}));
vi.mock("../inbound", () => ({ InboundQueue: class {} }));
vi.mock("../routing", () => ({ configuredCompany: vi.fn(), createInboundRouter: vi.fn() }));
vi.mock("../admin-relay", () => ({ drainAdminRelays: async () => {} }));
vi.mock("../user-notices", () => ({ drainUserNotices: async () => {} }));
vi.mock("../outbound-receipts", () => ({ reconcileOutboundReceipts: async () => undefined }));
vi.mock("../worker", () => ({ InboundWorker: class { setConnected() {} async tick() {} } }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
// Made up. No service issued it.
const TOKEN = "relay-token-made-up-0123456789";
const SYNC_MS = 10_000;
const url = "http://localhost/api/external-comms/config/relay";
const params = { params: Promise.resolve({ provider: "relay" }) };
const admin = (companyUuid: string) => ({ type: "user", companyUuid, actorUuid: "admin-of-" + companyUuid, workspaceAdmin: true });

const unused = async (): Promise<never> => { throw new Error("Not used by these tests"); };
const field = (key: string, type: "bool" | "string" | "secret", value?: unknown) => ({ key, type, labelKey: "", helpKey: "", default: value });

class RelayError extends Error {
  name = "RelayError";
}

/** A second provider, small enough to read here. Its settings code throws on a quiet window it cannot parse, which nothing checks on a save. */
function relay(over: Partial<ExternalProviderModule["declaration"]> = {}, readable = (window: unknown) => /^\d+d$/.test(String(window))) {
  const connect = vi.fn(async (lifecycle: ProviderLifecycle) => { lifecycle.connected(); });
  const extension: ExternalProviderModule = {
    id: "relay", displayName: "Relay", connectionName: "Relay socket",
    declaration: {
      fields: [field("enabled", "bool", true), field("admin", "string", "R1"), field("quietWindow", "string", "14d"), field("token", "secret")],
      ...over,
    },
    commonSettings: ({ enabled, admin: adminUser, quietWindow, token }) => {
      if (!readable(quietWindow)) throw new RelayError(`Quiet window ${String(quietWindow)} is not readable (token ${String(token)})`);
      return {
        enabled: enabled === true, adminUser: adminUser as string, companyUuid: process.env.RELAY_COMPANY_UUID || undefined,
        subscriptionWindowMs: parseInt(String(quietWindow)) * 86_400_000,
        watchdog: { errorWindowMs: 1, shortSessionMs: 1, retryMinMs: 1, retryMaxMs: 1, errorStormCount: 1, shortSessionLimit: 1 },
      };
    },
    connectionKey: ({ token }) => String(token),
    create: () => {
      const provider: ExternalChannelProvider = {
        ...slackPlatform, id: "relay", connect, configure: () => {}, disconnect: async () => {}, health: () => ({ connected: true }),
        onInbound: () => () => {}, send: unused, read: unused, readInbound: unused, openDirectMessage: unused, permalink: unused, subscribe: unused,
      };
      return provider;
    },
  };
  return { extension, connect };
}

function save(companyUuid: string, values: Record<string, unknown>) {
  const previous = mocks.rows.get("relay");
  mocks.rows.set("relay", {
    provider: "relay", companyUuid, values, secrets: {}, updatedByUuid: "admin-of-" + companyUuid, updatedAt: new Date(+(previous?.updatedAt ?? 0) + 1_000),
  });
}

/** Starts Chorus with the provider registered, as a restart does: the saved settings are applied before anything else runs. */
async function boot({ extension }: { extension: ExternalProviderModule }) {
  vi.stubEnv("CHORUS_USE_PGLITE", undefined);
  (await import("../registry")).registerProviderModule(extension);
  await (await import("../config/sync")).startExternalCommsConfigSync();
  const { GET, PUT } = await import("@/app/api/external-comms/config/[provider]/route");
  const { GET: USERS } = await import("@/app/api/external-comms/config/[provider]/users/route");
  const as = (companyUuid: string) => mocks.auth.mockResolvedValue(admin(companyUuid));
  return {
    load: (companyUuid: string) => (as(companyUuid), GET(new NextRequest(url), params)),
    users: (companyUuid: string) => (as(companyUuid), USERS(new NextRequest(url + "/users"), params)),
    change: (companyUuid: string, fields: Record<string, unknown>) =>
      (as(companyUuid), PUT(new NextRequest(url, { method: "PUT", body: JSON.stringify({ fields }) }), params)),
  };
}

const shown = async (response: Response, key: string) =>
  ((await response.json()).data.fields as { key: string; value?: unknown }[]).find(entry => entry.key === key)?.value;
const refusal = async (response: Response) => [response.status, (await response.json()).error.details?.problem?.code];
const running = async () => (await import("../registry")).enabledProviders().map(({ id }) => id);

beforeEach(() => {
  vi.stubEnv("CHORUS_SECRETS_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("RELAY_COMPANY_UUID", undefined);
  mocks.companies = [OWNER, OTHER];
});

afterEach(() => {
  const { chorusExternalConfigSync: sync, chorusExternalComms: comms } = globalThis as {
    chorusExternalConfigSync?: { timer: NodeJS.Timeout }; chorusExternalComms?: { runners: Map<string, { stop?: AbortController }> };
  };
  clearInterval(sync?.timer);
  for (const runner of comms?.runners.values() ?? []) runner.stop?.abort();
  for (const key of ["chorusExternalComms", "chorusExternalSettings", "chorusExternalConfigSync"]) Reflect.deleteProperty(globalThis, key);
  mocks.rows.clear();
  mocks.log.length = 0;
  mocks.waiting.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

describe("a provider whose saved settings make its settings code throw", () => {
  it("lets an admin of the workspace that owns them load, correct and save them, and the provider runs again", async () => {
    save(OWNER, { quietWindow: "soon" });
    const provider = relay();
    const { load, users, change } = await boot(provider);
    expect(await running()).toEqual([]);
    expect(provider.connect).not.toHaveBeenCalled();

    const loaded = await load(OWNER);
    expect(loaded.status).toBe(200);
    expect(await shown(loaded, "quietWindow")).toBe("soon");
    expect((await users(OWNER)).status).toBe(200);

    const saved = await change(OWNER, { quietWindow: "7d" });
    expect(saved.status).toBe(200);
    expect(await shown(saved, "quietWindow")).toBe("7d");
    expect(mocks.rows.get("relay")!.values).toEqual({ quietWindow: "7d" });
    expect(await running()).toEqual(["relay"]);
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());
  });

  it("answers a save of values that its settings code cannot read, so they can be corrected at once", async () => {
    save(OWNER, {});
    const provider = relay();
    const { change } = await boot(provider);
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());

    const broken = await change(OWNER, { quietWindow: "soon" });
    expect(broken.status).toBe(200);
    expect(await shown(broken, "quietWindow")).toBe("soon");
    const corrected = await change(OWNER, { quietWindow: "7d" });
    expect(corrected.status).toBe(200);
    expect(await running()).toEqual(["relay"]);
  });

  it("runs again on an instance that did not take the corrected save", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    save(OWNER, { quietWindow: "soon" });
    const provider = relay();
    await boot(provider);
    expect(await running()).toEqual([]);

    save(OWNER, { quietWindow: "7d" });
    await vi.advanceTimersByTimeAsync(SYNC_MS);
    await vi.waitFor(() => expect(provider.connect).toHaveBeenCalledOnce());
    expect(await running()).toEqual(["relay"]);
  });

  it("lets them be corrected when the provider's check of the saved values throws too", async () => {
    save(OWNER, { quietWindow: "soon" });
    const provider = relay({
      validate: ({ quietWindow }) => {
        if (quietWindow === "soon") throw new RelayError("Cannot compare soon");
        return {};
      },
    });
    const { change } = await boot(provider);

    expect((await change(OWNER, { quietWindow: "7d" })).status).toBe(200);
    expect(mocks.rows.get("relay")!.values).toEqual({ quietWindow: "7d" });
  });

  it.each([
    ["the saved row names the owner", undefined],
    ["the deployment binds the provider to the owner", OWNER],
  ])("refuses an admin of another workspace as for a working provider, when %s", async (_case, binding) => {
    vi.stubEnv("RELAY_COMPANY_UUID", binding);
    save(OWNER, { quietWindow: "soon" });
    const before = JSON.stringify(mocks.rows.get("relay"));
    const { load, users, change } = await boot(relay());
    expect(await running()).toEqual([]);

    const refused = [403, "notAvailable"];
    expect(await refusal(await load(OTHER))).toEqual(refused);
    expect(await refusal(await users(OTHER))).toEqual(refused);
    expect(await refusal(await change(OTHER, { quietWindow: "7d" }))).toEqual(refused);
    expect(await refusal(await change(OTHER, { enabled: false, token: TOKEN }))).toEqual(refused);
    expect(JSON.stringify(mocks.rows.get("relay"))).toBe(before);
    expect((await load(OWNER)).status).toBe(200);
  });

  it("stays closed to every workspace when the deployment's own values cannot be read either", async () => {
    save(OWNER, { quietWindow: "7d" });
    const { load, change } = await boot(relay({}, () => false));

    for (const response of [await load(OWNER), await load(OTHER), await change(OWNER, { quietWindow: "9d" })]) {
      expect(response.status).toBe(500);
    }
    expect(mocks.rows.get("relay")!.values).toEqual({ quietWindow: "7d" });
    expect(mocks.log.join("")).toContain("The settings of Relay could not be read (RelayError)");
  });
});

describe("a save that a provider's own code fails on", () => {
  // Fails only on values that carry a token, as a check of the token with the service would.
  const quoting = (values: Record<string, unknown>) => {
    if (values.token) throw new RelayError(`The service refused ${String(values.token)}`);
    return {};
  };

  it.each<[string, Partial<ExternalProviderModule["declaration"]>]>([
    ["validate", { validate: quoting }],
    ["checkWrites", { checkWrites: async (_companyUuid, written) => quoting(written) }],
    ["prepare", { prepare: async next => { quoting(next); } }],
  ])("keeps a token that %s quotes in its error out of the log and the response", async (_hook, declaration) => {
    // Development is where the response carries the message of an unexpected error.
    vi.stubEnv("NODE_ENV", "development");
    save(OWNER, {});
    const before = JSON.stringify(mocks.rows.get("relay"));
    const { change } = await boot(relay(declaration));
    mocks.log.length = 0;

    const response = await change(OWNER, { token: TOKEN });
    expect(response.status).toBe(500);
    const body = await response.text();
    const log = mocks.log.join("");
    expect({ response: body.includes(TOKEN), log: log.includes(TOKEN) }).toEqual({ response: false, log: false });
    // The log still says which provider failed and with what kind of error.
    expect(log).toContain("The settings of Relay could not be checked (RelayError)");
    expect(JSON.parse(body).error.message).toBe("The settings of Relay could not be checked (RelayError)");
    expect(JSON.stringify(mocks.rows.get("relay"))).toBe(before);
  });

  it("still reports a refusal the provider declares", async () => {
    const { ConfigReloadError, defineProblems } = await import("../config/problems");
    const problem = defineProblems("relay.", { refused: "The service refused the token" })("refused");
    save(OWNER, {});
    const { change } = await boot(relay({ prepare: async () => { throw new ConfigReloadError(problem, { token: problem }); } }));

    const response = await change(OWNER, { token: TOKEN });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({ code: "RELOAD_REJECTED", details: { problem: { code: "relay.refused" }, problems: { token: { code: "relay.refused" } } } });
    expect(mocks.rows.get("relay")!.secrets).toEqual({});
  });
});
