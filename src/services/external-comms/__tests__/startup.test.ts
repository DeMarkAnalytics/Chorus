import { Client, DatabaseError } from "pg";
import { afterEach, expect, it, vi } from "vitest";
import type { ExternalChannelProvider, ExternalMessage } from "../provider";
import { slackPlatform } from "../providers/slack/platform";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  acquire: vi.fn(),
  log: vi.fn(),
  construct: vi.fn(),
  onInbound: vi.fn(),
  persist: vi.fn(),
  workerTick: vi.fn(),
  replays: [] as { user: string; open: () => Promise<{ channel: string; after?: string }> }[],
  error: vi.fn(),
  drainUserNotices: vi.fn(async () => {}),
}));

vi.mock("node:timers/promises", () => ({
  setTimeout: (_duration: number, _value: unknown, { signal }: { signal?: AbortSignal } = {}) =>
    new Promise<void>(resolve => {
      if (signal?.aborted) resolve();
      else signal?.addEventListener("abort", () => resolve(), { once: true });
    }),
}));
vi.mock("@/lib/logger", () => ({
  default: { child: () => ({ info: mocks.log, warn: vi.fn(), error: mocks.error }) },
}));
vi.mock("../connection-lock", () => ({ acquireExternalConnectionLock: mocks.acquire }));
vi.mock("../health", () => ({
  HEALTH_HEARTBEAT_MS: 10_000,
  flushHealthNotice: vi.fn().mockResolvedValue(undefined),
  recordOutbound: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../inbound", () => ({ InboundQueue: class { persist = mocks.persist; } }));
vi.mock("../routing", () => ({ configuredCompany: vi.fn(), createInboundRouter: vi.fn() }));
vi.mock("../outbound-receipts", () => ({ reconcileOutboundReceipts: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../user-notices", () => ({ drainUserNotices: mocks.drainUserNotices }));
vi.mock("../worker", () => ({
  InboundWorker: class {
    constructor(_queue: unknown, admin: (typeof mocks.replays)[number]) { mocks.replays.push(admin); }
    setConnected() {}
    tick = mocks.workerTick;
  },
}));
vi.mock("../providers/slack/adapter", () => ({
  SlackProvider: class implements ExternalChannelProvider {
    id = "slack";
    capabilities = slackPlatform.capabilities;
    text = slackPlatform.text;
    idProblem = slackPlatform.idProblem;
    isDirectMessage = slackPlatform.isDirectMessage;
    messageTime = slackPlatform.messageTime;
    positionAt = slackPlatform.positionAt;
    connect = mocks.connect;
    async disconnect() {}
    configure() {}
    async readInbound() { return { messages: [] }; }
    async openDirectMessage() { return "DADMIN"; }
    async read() { return { messages: [] }; }
    async send() { return { channel: "DADMIN", ts: "1" }; }
    async permalink() { return ""; }
    async subscribe() {}
    health() { return { connected: false }; }
    constructor() { mocks.construct(); }
    onInbound = mocks.onInbound.mockReturnValue(() => {});
  },
}));

afterEach(() => {
  for (const key of ["chorusExternalComms", "chorusExternalSettings"]) Reflect.deleteProperty(globalThis, key);
  mocks.replays.length = 0;
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it("leaves the socket and owner election idle when disabled", async () => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  expect(mocks.acquire).not.toHaveBeenCalled();
  expect(mocks.construct).not.toHaveBeenCalled();
});

const runner = () => (globalThis as { chorusExternalComms?: { runners: Map<string, { running?: unknown; stop?: AbortController }> } })
  .chorusExternalComms?.runners.get("slack");

function enableSlack() {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", "UADMIN");
  vi.stubEnv("EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", undefined);
  vi.stubEnv("CHORUS_USE_PGLITE", undefined);
  vi.stubEnv("EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER", undefined);
  vi.stubEnv("SLACK_APP_TOKEN", "test-app");
  vi.stubEnv("SLACK_BOT_TOKEN", "test-bot");
}

it.each([
  { refused: false, configuredTimeout: undefined, expectedTimeout: 5_000 },
  { refused: true, configuredTimeout: "90000", expectedTimeout: 5_000 },
  { refused: false, configuredTimeout: "1000", expectedTimeout: 1_000 },
])("sets server TCP timeouts and uses a $expectedTimeout ms query timeout (setting refused: $refused)", async ({
  refused, configuredTimeout, expectedTimeout,
}) => {
  enableSlack();
  const { acquireExternalConnectionLock } = await vi.importActual<typeof import("../connection-lock")>("../connection-lock");
  const url = new URL("postgresql://localhost/test");
  if (configuredTimeout) url.searchParams.set("query_timeout", configuredTimeout);
  const client = Object.assign(new Client({ connectionString: url.href }), {
    connect: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(async (query: string | { text: string; query_timeout: number }) => {
      const sql = typeof query === "string" ? query : query.text;
      if (refused && sql.startsWith("SET tcp_keepalives_count")) {
        const error = new DatabaseError("setting is unavailable", 0, "error");
        error.severity = "ERROR";
        error.code = "22023";
        throw error;
      }
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ locked: true }] };
      if (sql.includes("AS since")) return { rows: [{ since: null, reported: false }] };
      return { rows: [], rowCount: 1 };
    }),
  });
  mocks.acquire.mockResolvedValue(undefined).mockImplementationOnce(() =>
    acquireExternalConnectionLock("slack", client),
  );
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  const { applySettings, envValues } = await import("../settings");
  startExternalComms(slackModule);
  try {
    await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
    expect(client.query.mock.calls.slice(0, 6).map(([query]) => typeof query === "string" ? query.trim() : query)).toEqual([
      "SET tcp_keepalives_idle = 10",
      "SET tcp_keepalives_interval = 5",
      "SET tcp_keepalives_count = 3",
      "SET tcp_user_timeout = 25000",
      expect.stringContaining('INSERT INTO "ExternalConnectionLock"'),
      expect.stringContaining("pg_try_advisory_lock"),
    ]);
    expect(client.query).toHaveBeenCalledWith(expect.objectContaining({ text: "SELECT 1", query_timeout: expectedTimeout }));
    expect(client.query).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining('"lastInboundAt" = COALESCE'),
      query_timeout: expectedTimeout,
    }));
  } finally {
    applySettings("slack", { ...envValues(slackModule.declaration), enabled: false });
    startExternalComms(slackModule);
    client.emit("end");
    await vi.waitFor(() => expect(runner()?.running).toBeUndefined());
  }
});

it("keeps one connection across startup calls and a module reload", async () => {
  enableSlack();
  mocks.acquire.mockResolvedValue({
    signal: new AbortController().signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const first = await import("../index");
  const { slackModule } = await import("../providers/slack");
  first.startExternalComms(slackModule);
  first.startExternalComms(slackModule);
  vi.resetModules();
  const reloaded = await import("../index");
  reloaded.startExternalComms(slackModule);

  expect(reloaded.externalProviders).toBe(first.externalProviders);
  expect(mocks.acquire).toHaveBeenCalledOnce();
  expect(mocks.construct).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(mocks.drainUserNotices).toHaveBeenCalledWith(first.externalProviders.get("slack"), expect.any(Function)));
  expect(mocks.log).toHaveBeenCalledWith({ provider: "slack", pid: process.pid }, "External socket connected");
});

it("queues a non-admin DM without acknowledging it when the initial health publish loses its owner", async () => {
  enableSlack();
  const owner = new AbortController();
  const publishStarted = Promise.withResolvers<void>();
  const finishPublish = Promise.withResolvers<void>();
  const close = vi.fn().mockResolvedValue(undefined);
  mocks.acquire.mockResolvedValue({
    signal: owner.signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn(async () => {
      publishStarted.resolve();
      await finishPublish.promise;
    }),
    close,
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  await publishStarted.promise;
  const receive = mocks.onInbound.mock.calls[0][0] as (message: ExternalMessage) => Promise<void>;
  const message = {
    channel: "D123", ts: "1000.000001", originalAt: new Date(), directMessage: true, user: "UOTHER", text: "hello", raw: {},
  };
  try {
    await expect(receive(message)).rejects.toThrow();
    expect(mocks.persist).toHaveBeenCalledExactlyOnceWith(message);
    expect(mocks.workerTick).not.toHaveBeenCalled();
  } finally {
    owner.abort();
    finishPublish.resolve();
  }
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(mocks.log).not.toHaveBeenCalledWith({ provider: "slack", pid: process.pid }, "External socket connected");
  expect(mocks.persist).toHaveBeenCalledExactlyOnceWith(message);
  expect(mocks.workerTick).not.toHaveBeenCalled();
});

it("stops the runner when stored settings disable Slack, and keeps the provider and its subscriptions", async () => {
  enableSlack();
  const owner = new AbortController();
  mocks.acquire.mockResolvedValue({
    signal: owner.signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const { startExternalComms, externalProviders } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  const { applySettings, envValues } = await import("../settings");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  const provider = externalProviders.get("slack");

  applySettings("slack", { ...envValues(slackModule.declaration), enabled: false });
  startExternalComms(slackModule);
  owner.abort();
  await vi.waitFor(() => expect(runner()?.running).toBeUndefined());
  expect(externalProviders.get("slack")).toBe(provider);

  applySettings("slack", envValues(slackModule.declaration));
  mocks.acquire.mockResolvedValue(null);
  startExternalComms(slackModule);
  expect(mocks.construct).toHaveBeenCalledOnce();
});

it("restarts the runner when Slack is re-enabled while the previous runner is still draining", async () => {
  enableSlack();
  const owner = new AbortController();
  mocks.acquire.mockResolvedValueOnce({
    signal: owner.signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  }).mockResolvedValue(null);
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  const { applySettings, envValues } = await import("../settings");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());

  applySettings("slack", { ...envValues(slackModule.declaration), enabled: false });
  startExternalComms(slackModule);
  applySettings("slack", envValues(slackModule.declaration));
  startExternalComms(slackModule); // the old runner is still draining, so this one is a no-op
  expect(mocks.acquire).toHaveBeenCalledOnce();

  owner.abort();
  await vi.waitFor(() => expect(mocks.acquire).toHaveBeenCalledTimes(2));
});

it("stops the running socket when the settings that replace it are unusable", async () => {
  enableSlack();
  const owner = new AbortController();
  mocks.acquire.mockResolvedValue({
    signal: owner.signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  const { applySettings, envValues } = await import("../settings");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  const stop = runner()!.stop!;

  applySettings("slack", { ...envValues(slackModule.declaration), appToken: undefined });
  startExternalComms(slackModule);
  expect(stop.signal.aborted).toBe(true);
  owner.abort();
  await vi.waitFor(() => expect(runner()?.running).toBeUndefined());
});

it("replays the admin's direct messages from EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER", async () => {
  enableSlack();
  vi.stubEnv("EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER", "1780000000.000100");
  mocks.acquire.mockResolvedValue({
    signal: new AbortController().signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
  });
  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(mocks.replays).toHaveLength(1));
  expect(mocks.replays[0].user).toBe("UADMIN");
  expect(await mocks.replays[0].open()).toEqual({ channel: "DADMIN", after: "1780000000.000100" });
});

it("does not start with a malformed EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER", async () => {
  enableSlack();
  vi.stubEnv("EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER", "yesterday");
  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  expect(mocks.acquire).not.toHaveBeenCalled();
  expect(mocks.error).toHaveBeenCalledWith({ provider: "slack" },
    "Slack external communications cannot start: EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER must be a Slack timestamp");
});

it.each([
  ["switched off", () => vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false"), true],
  ["given another token", () => vi.stubEnv("SLACK_APP_TOKEN", "other-app"), false],
] as const)("tells the lock whether the provider was %s", async (_, change, switchedOff) => {
  enableSlack();
  const owner = new AbortController();
  const close = vi.fn().mockResolvedValue(undefined);
  mocks.acquire.mockResolvedValue({
    signal: owner.signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
    close,
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());
  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  change();
  startExternalComms(slackModule);
  owner.abort();
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(close).toHaveBeenNthCalledWith(1, { switchedOff });
});

it("continues the outage that the lock has stored", async () => {
  enableSlack();
  const owner = new AbortController();
  const outage = { since: new Date(1_700_000_000_000), reported: true };
  const publishHealth = vi.fn().mockResolvedValue(undefined);
  mocks.acquire.mockResolvedValue({
    signal: owner.signal, outage, publishHealth,
    check: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());
  const { startExternalComms } = await import("../index");
  const { slackModule } = await import("../providers/slack");
  startExternalComms(slackModule);
  await vi.waitFor(() => expect(publishHealth).toHaveBeenCalled());
  expect(publishHealth.mock.calls[0][0]).toMatchObject({ state: "unhealthy", outage });
  owner.abort();
});
