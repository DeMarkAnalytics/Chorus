import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalChannelProvider, ExternalProviderModule, ProviderHooks, ProviderLifecycle } from "../provider";
import { slackPlatform } from "../providers/slack/platform";
import type { AuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  readRow: vi.fn(),
  queues: [] as string[],
  drainAdminRelays: vi.fn(async (_provider: { id: string }) => {}),
  drainUserNotices: vi.fn(async (_provider: { id: string }) => {}),
  reconcile: vi.fn(async (_provider: { id: string }) => undefined),
  flushHealth: vi.fn(async (_id: string) => {}),
  recordOutbound: vi.fn(async (_id: string) => {}),
  feedbackRules: [] as (((error: unknown) => boolean) | undefined)[],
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
vi.mock("@/lib/logger", async importOriginal => {
  const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => quiet };
  return { ...(await importOriginal<typeof import("@/lib/logger")>()), default: quiet };
});
vi.mock("@/lib/prisma", () => ({ prisma: { externalProviderConfig: { findUnique: mocks.readRow } } }));
vi.mock("../providers", () => ({ providerModules: [] }));
vi.mock("../connection-lock", () => ({ acquireExternalConnectionLock: mocks.acquire }));
vi.mock("../health", () => ({ HEALTH_HEARTBEAT_MS: 10_000, flushHealthNotice: mocks.flushHealth, recordOutbound: mocks.recordOutbound }));
vi.mock("../inbound", () => ({ InboundQueue: class { constructor(id: string) { mocks.queues.push(id); } } }));
vi.mock("../routing", () => ({ configuredCompany: vi.fn(), createInboundRouter: vi.fn() }));
vi.mock("../admin-relay", () => ({ drainAdminRelays: mocks.drainAdminRelays }));
vi.mock("../user-notices", () => ({ drainUserNotices: mocks.drainUserNotices }));
vi.mock("../outbound-receipts", () => ({ reconcileOutboundReceipts: mocks.reconcile }));
vi.mock("../worker", () => ({
  InboundWorker: class {
    constructor(...args: unknown[]) { mocks.feedbackRules.push(args[7] as (typeof mocks.feedbackRules)[number]); }
    setConnected() {}
    async tick() {}
  },
}));

const field = (key: string, type: "bool" | "string", value?: unknown) => ({ key, type, labelKey: "", helpKey: "", default: value });

const unused = async (): Promise<never> => { throw new Error("Not used by these tests"); };

function stub(id: string, over: Partial<ExternalProviderModule> = {}, sendReceipts = true) {
  const connect = vi.fn(async (lifecycle: ProviderLifecycle) => { lifecycle.connected(); });
  const configure = vi.fn();
  let hooks!: ProviderHooks;
  const extension: ExternalProviderModule = {
    id, displayName: id, connectionName: id,
    declaration: { fields: [field("enabled", "bool", true), field("admin", "string", "admin-" + id), field("token", "string", "t1")] },
    commonSettings: ({ enabled, admin }) => ({
      enabled: enabled === true, adminUser: admin as string | undefined, subscriptionWindowMs: 1_000,
      watchdog: { errorWindowMs: 1, shortSessionMs: 1, retryMinMs: 1, retryMaxMs: 1, errorStormCount: 1, shortSessionLimit: 1 },
    }),
    connectionKey: ({ token }) => String(token),
    startProblem: ({ token }) => token ? undefined : "a token is required",
    create: (_values, given) => {
      hooks = given;
      const provider: ExternalChannelProvider = {
        ...slackPlatform, capabilities: { ...slackPlatform.capabilities, sendReceipts },
        id, connect, configure, disconnect: async () => {}, health: () => ({ connected: true }), onInbound: () => () => {},
        send: unused, read: unused, readInbound: unused, openDirectMessage: unused, permalink: unused, subscribe: unused,
      };
      return provider;
    },
    ...over,
  };
  return { extension, connect, configure, hooks: () => hooks };
}

const locks = new Map<string, AbortController>();
/** Ends every wait of the run loops. */
function tick() {
  const waiting = [...mocks.waiting];
  mocks.waiting.clear();
  for (const resolve of waiting) resolve();
}
const runners = () => (globalThis as unknown as {
  chorusExternalComms: { runners: Map<string, { running?: unknown; stop?: AbortController }> };
}).chorusExternalComms.runners;
const drained = (mock: { mock: { calls: [{ id: string }][] } }) => new Set(mock.mock.calls.map(([provider]) => provider.id));

beforeEach(() => {
  mocks.readRow.mockResolvedValue(null);
  mocks.acquire.mockImplementation(async (id: string) => {
    const owner = new AbortController();
    locks.set(id, owner);
    return { signal: owner.signal, check: async () => {}, publishHealth: async () => {}, close: async () => {} };
  });
});

afterEach(() => {
  const { chorusExternalConfigSync: sync } = globalThis as { chorusExternalConfigSync?: { timer: NodeJS.Timeout } };
  clearInterval(sync?.timer);
  for (const key of ["chorusExternalComms", "chorusExternalSettings", "chorusExternalConfigSync"]) {
    Reflect.deleteProperty(globalThis, key);
  }
  locks.clear();
  mocks.waiting.clear();
  mocks.queues.length = 0;
  mocks.feedbackRules.length = 0;
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

async function boot(...stubs: { extension: ExternalProviderModule }[]) {
  vi.stubEnv("CHORUS_USE_PGLITE", undefined);
  const { registerProviderModule } = await import("../registry");
  for (const { extension } of stubs) registerProviderModule(extension);
  await (await import("../config/sync")).startExternalCommsConfigSync();
  return import("../index");
}

describe("provider registry", () => {
  it("lists providers in registration order and rejects an unknown one", async () => {
    const { registerProviderModule, listProviderModules, findProviderModule, providerModule, commonSettings } = await import("../registry");
    const [beta, alpha] = [stub("beta"), stub("alpha")];
    registerProviderModule(beta.extension);
    registerProviderModule(alpha.extension);
    expect(listProviderModules().map(({ id }) => id)).toEqual(["beta", "alpha"]);
    expect(providerModule("alpha")).toBe(alpha.extension);
    expect(commonSettings("alpha").adminUser).toBe("admin-alpha");
    expect(findProviderModule("gamma")).toBeUndefined();
    expect(() => commonSettings("gamma")).toThrow("Unknown external provider: gamma");
  });

  it("refuses a second provider with an ID that is taken", async () => {
    const { registerProviderModule, providerModule } = await import("../registry");
    const first = stub("alpha");
    registerProviderModule(first.extension);
    expect(() => registerProviderModule(stub("alpha").extension)).toThrow("External provider already registered: alpha");
    expect(providerModule("alpha")).toBe(first.extension);
  });

  it("keeps its modules when another bundle loads its own copy", async () => {
    const registry = await import("../registry");
    const [own, other] = [stub("alpha"), stub("alpha")];
    registry.registerProviderModule(own.extension);
    vi.resetModules();
    (await import("../registry")).registerProviderModule(other.extension);
    expect(registry.providerModule("alpha")).toBe(own.extension);
  });

  it("keeps the settings and saved workspace of each provider apart", async () => {
    const { registerProviderModule, commonSettings, providerCompanyUuid } = await import("../registry");
    const { applySettings, settingsGeneration } = await import("../settings");
    for (const id of ["alpha", "beta"]) registerProviderModule(stub(id).extension);
    applySettings("alpha", { enabled: false, admin: "other" }, "company-a");
    expect(commonSettings("alpha")).toMatchObject({ enabled: false, adminUser: "other" });
    expect(commonSettings("beta")).toMatchObject({ enabled: true, adminUser: "admin-beta" });
    expect([providerCompanyUuid("alpha"), providerCompanyUuid("beta")]).toEqual(["company-a", undefined]);
    expect([settingsGeneration("alpha"), settingsGeneration("beta")]).toEqual([1, 0]);
  });
});

describe("enabled providers", () => {
  const broken = () => stub("alpha", { commonSettings: () => { throw new TypeError("secret-token is not valid"); } });

  it("skips one whose settings code throws, and logs which one", async () => {
    const { registerProviderModule, enabledProviders } = await import("../registry");
    const { default: logger } = await import("@/lib/logger");
    const beta = stub("beta");
    for (const { extension } of [broken(), beta]) registerProviderModule(extension);
    expect(enabledProviders()).toEqual([beta.extension]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      { provider: "alpha", err: new Error("The settings of alpha could not be read (TypeError)") }, expect.any(String));
  });

  const badVariable = () => {
    vi.stubEnv("ALPHA_TOKEN", "secret-token");
    const alpha = stub("alpha");
    Object.assign(alpha.extension.declaration.fields[2], { envVar: "ALPHA_TOKEN", fromEnv: (raw: string) => JSON.parse(raw) });
    return alpha;
  };

  it.each([
    ["settings", broken, "The settings of alpha could not be read (TypeError)"],
    ["environment", badVariable, "ALPHA_TOKEN could not be read (SyntaxError)"],
  ])("keeps the message of its %s code out of the log, and of the errors for agents and the settings page", async (_code, make, message) => {
    const { registerProviderModule, enabledProviders } = await import("../registry");
    const { default: logger } = await import("@/lib/logger");
    const { runningProvider } = await import("../outbound");
    const { getProviderConfigView } = await import("../config/service");
    const { extension } = make();
    registerProviderModule(extension);
    const safe = new Error(message);
    expect(enabledProviders()).toEqual([]);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith({ provider: "alpha", err: safe }, expect.any(String));
    expect(() => runningProvider(extension)).toThrow(safe);
    const admin = { type: "user", companyUuid: "c", actorUuid: "u", workspaceAdmin: true } as unknown as AuthContext;
    await expect(getProviderConfigView(admin, "alpha")).rejects.toThrow(safe);
  });

  it("does not log one that is switched off", async () => {
    const { registerProviderModule, enabledProviders } = await import("../registry");
    const { default: logger } = await import("@/lib/logger");
    const off = stub("off");
    off.extension.declaration.fields[0].default = false;
    registerProviderModule(off.extension);
    expect(enabledProviders()).toEqual([]);
    expect(logger.error).not.toHaveBeenCalled();
  });
});

describe("provider isolation", () => {
  it("gives every enabled provider its own lock, queue, connection and loops", async () => {
    const [alpha, beta, off] = [stub("alpha"), stub("beta"), stub("off")];
    off.extension.declaration.fields[0].default = false;
    await boot(alpha, beta, off);
    await vi.waitFor(() => {
      expect(alpha.connect).toHaveBeenCalledOnce();
      expect(beta.connect).toHaveBeenCalledOnce();
    });
    expect(mocks.acquire.mock.calls.map(([id]) => id)).toEqual(["alpha", "beta"]);
    expect(mocks.queues).toEqual(["alpha", "beta"]);
    const both = new Set(["alpha", "beta"]);
    await vi.waitFor(() => {
      expect(drained(mocks.drainAdminRelays)).toEqual(both);
      expect(drained(mocks.drainUserNotices)).toEqual(both);
      expect(drained(mocks.reconcile)).toEqual(both);
      expect(new Set(mocks.flushHealth.mock.calls.map(([id]) => id))).toEqual(both);
    });
    await beta.hooks().onOutbound({ at: new Date(), ok: true });
    expect(mocks.recordOutbound.mock.calls.map(([id]) => id)).toEqual(["beta"]);
    expect(off.connect).not.toHaveBeenCalled();
  });

  it.each<[string, () => { extension: ExternalProviderModule }]>([
    ["fails to start", () => stub("alpha", { create: () => { throw new Error("broken"); } })],
    ["cannot read its own settings", () => stub("alpha", { commonSettings: () => { throw new Error("broken"); } })],
    ["lacks a setting", () => stub("alpha", { startProblem: () => "a token is required" })],
    ["cannot get its lock", () => {
      const acquire = mocks.acquire.getMockImplementation()!;
      mocks.acquire.mockImplementation(async (id: string) => { if (id === "alpha") throw new Error("no lock"); return acquire(id); });
      return stub("alpha");
    }],
    ["cannot be read from the database", () => {
      mocks.readRow.mockImplementation(async ({ where }: { where: { provider: string } }) => { if (where.provider === "alpha") throw new Error("no row"); return null; });
      return stub("alpha", { startProblem: () => "a token is required" });
    }],
  ])("runs the next provider when one %s", async (_case, broken) => {
    const beta = stub("beta");
    const { externalProviders } = await boot(broken(), beta);
    await vi.waitFor(() => expect(beta.connect).toHaveBeenCalledOnce());
    expect(externalProviders.get("beta")).toBeDefined();
  });

  it("tells the worker not to repeat feedback that may have arrived, only without send receipts", async () => {
    const [alpha, beta] = [stub("alpha"), stub("beta", {}, false)];
    await boot(alpha, beta);
    await vi.waitFor(() => expect(mocks.feedbackRules).toHaveLength(2));
    const [withReceipts, without] = mocks.feedbackRules;
    expect(withReceipts).toBeUndefined();
    const { ReplayRateLimited } = await import("../provider");
    expect(without!(new Error("connection reset"))).toBe(false);
    expect(without!(new ReplayRateLimited(0))).toBe(true);
  });

  it("does not wait for a provider whose settings never arrive", async () => {
    mocks.readRow.mockImplementation(({ where }: { where: { provider: string } }) => where.provider === "alpha" ? new Promise(() => {}) : Promise.resolve(null));
    const [alpha, beta] = [stub("alpha"), stub("beta")];
    void boot(alpha, beta);
    await vi.waitFor(() => expect(beta.connect).toHaveBeenCalledOnce());
    expect(alpha.connect).not.toHaveBeenCalled();
  });

  it("keeps the other provider connected when one is turned off or loses its lock", async () => {
    const [alpha, beta] = [stub("alpha"), stub("beta")];
    const { startExternalComms } = await boot(alpha, beta);
    await vi.waitFor(() => expect(beta.connect).toHaveBeenCalledOnce());
    const { applySettings } = await import("../settings");
    applySettings("alpha", { enabled: false });
    startExternalComms(alpha.extension);
    locks.get("alpha")!.abort();
    await vi.waitFor(() => expect(runners().get("alpha")!.running).toBeUndefined());
    expect(runners().get("beta")!.running).toBeDefined();
    expect(runners().get("beta")!.stop!.signal.aborted).toBe(false);
    expect(locks.get("beta")!.signal.aborted).toBe(false);
  });

  it("reconnects a running provider when its credentials change, and only that one", async () => {
    const [alpha, beta] = [stub("alpha"), stub("beta")];
    await boot(alpha, beta);
    await vi.waitFor(() => expect(beta.connect).toHaveBeenCalledOnce());
    const { applySettings, currentValues } = await import("../settings");
    const next = { ...currentValues(alpha.extension), token: "t2" };
    applySettings("alpha", next);
    await vi.waitFor(() => { tick(); expect(alpha.connect).toHaveBeenCalledTimes(2); });
    expect(alpha.configure).toHaveBeenCalledExactlyOnceWith(next);
    expect(beta.configure).not.toHaveBeenCalled();
    expect(beta.connect).toHaveBeenCalledOnce();
  });

  it("hands new credentials only to the provider they belong to", async () => {
    const [alpha, beta] = [stub("alpha"), stub("beta")];
    const { startExternalComms } = await boot(alpha, beta);
    await vi.waitFor(() => expect(beta.connect).toHaveBeenCalledOnce());
    const { applySettings, currentValues } = await import("../settings");

    applySettings("alpha", { ...currentValues(alpha.extension), enabled: false });
    startExternalComms(alpha.extension);
    locks.get("alpha")!.abort();
    await vi.waitFor(() => expect(runners().get("alpha")!.running).toBeUndefined());
    const next = { ...currentValues(alpha.extension), enabled: true, token: "t2" };
    applySettings("alpha", next);
    startExternalComms(alpha.extension);
    await vi.waitFor(() => expect(alpha.connect).toHaveBeenCalledTimes(2));
    expect(alpha.configure).toHaveBeenCalledExactlyOnceWith(next);
    expect(beta.configure).not.toHaveBeenCalled();
    expect(beta.connect).toHaveBeenCalledOnce();
  });

  // In a production build, Settings and the startup hook each have their own copy of these modules.
  it("recognizes a provider's errors after another copy of the code switched it off and on", async () => {
    const atStartup = await import("../provider");
    const failures = [new atStartup.ReplayRateLimited(5_000), new atStartup.ExternalThreadUnavailable("D1", "1.0")];
    const alpha = stub("alpha");
    const { externalProviders } = await boot(alpha);
    await vi.waitFor(() => expect(mocks.drainAdminRelays).toHaveBeenCalled());
    const provider = externalProviders.get("alpha")!;
    provider.send = async () => { throw failures.shift(); };

    vi.resetModules();
    const { startExternalComms } = await import("../index");
    const { applySettings, currentValues } = await import("../settings");
    const { ReplayRateLimited, ExternalThreadUnavailable, wasRejected } = await import("../provider");
    expect(ReplayRateLimited).not.toBe(atStartup.ReplayRateLimited);
    const values = currentValues(alpha.extension);
    applySettings("alpha", { ...values, enabled: false });
    startExternalComms(alpha.extension);
    locks.get("alpha")!.abort();
    await vi.waitFor(() => expect(runners().get("alpha")!.running).toBeUndefined());
    mocks.drainAdminRelays.mockClear();
    applySettings("alpha", values);
    startExternalComms(alpha.extension);
    await vi.waitFor(() => expect(mocks.drainAdminRelays).toHaveBeenCalledWith(provider, expect.any(Function)));

    const failedSend = () => provider.send({ destination: { channel: "D1" }, text: "" }).catch((error: unknown) => error);
    const limited = await failedSend();
    expect(limited instanceof ReplayRateLimited && limited.retryAt).toBe(5_000);
    expect(limited instanceof ExternalThreadUnavailable).toBe(false);
    const missing = await failedSend();
    expect(missing instanceof ExternalThreadUnavailable && [missing.channel, missing.thread]).toEqual(["D1", "1.0"]);
    expect(missing instanceof ReplayRateLimited).toBe(false);
    expect([limited, missing, new Error("Timed out"), undefined].map(error => wasRejected({}, error))).toEqual([true, true, false, false]);
  });
});
