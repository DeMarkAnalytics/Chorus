import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  acquire: vi.fn(),
  log: vi.fn(),
  construct: vi.fn(),
}));

vi.mock("node:timers/promises", () => ({ setTimeout: () => new Promise(() => {}) }));
vi.mock("@/lib/logger", () => ({
  default: { child: () => ({ info: mocks.log, warn: vi.fn(), error: vi.fn() }) },
}));
vi.mock("../connection-lock", () => ({ acquireExternalConnectionLock: mocks.acquire }));
vi.mock("../health", () => ({
  HEALTH_HEARTBEAT_MS: 10_000,
  flushSlackHealthNotice: vi.fn().mockResolvedValue(undefined),
  recordSlackOutbound: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../inbound", () => ({ InboundQueue: class {} }));
vi.mock("../outbound-receipts", () => ({ reconcileOutboundReceipts: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../worker", () => ({
  InboundWorker: class {
    setConnected() {}
    async tick() {}
  },
}));
vi.mock("../slack", () => ({
  SlackProvider: class {
    id = "slack";
    connect = mocks.connect;
    health() { return {}; }
    constructor() { mocks.construct(); }
    onInbound() { return () => {}; }
  },
}));

afterEach(() => {
  Reflect.deleteProperty(globalThis, "chorusExternalComms");
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

it("leaves the socket and owner election idle when disabled", async () => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "false");
  const { startExternalComms } = await import("../index");
  startExternalComms();
  expect(mocks.acquire).not.toHaveBeenCalled();
  expect(mocks.construct).not.toHaveBeenCalled();
});

it("keeps one connection across startup calls and a module reload", async () => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", "true");
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ADMIN_USER_ID", "UADMIN");
  vi.stubEnv("EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS", undefined);
  vi.stubEnv("CHORUS_USE_PGLITE", undefined);
  vi.stubEnv("SLACK_APP_TOKEN", "test-app");
  vi.stubEnv("SLACK_BOT_TOKEN", "test-bot");
  mocks.acquire.mockResolvedValue({
    signal: new AbortController().signal,
    check: vi.fn().mockResolvedValue(undefined),
    publishHealth: vi.fn().mockResolvedValue(undefined),
  });
  mocks.connect.mockImplementation(async (lifecycle) => lifecycle.connected());

  const first = await import("../index");
  first.startExternalComms();
  first.startExternalComms();
  vi.resetModules();
  const reloaded = await import("../index");
  reloaded.startExternalComms();

  expect(reloaded.externalProviders).toBe(first.externalProviders);
  expect(mocks.acquire).toHaveBeenCalledOnce();
  expect(mocks.construct).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  expect(mocks.log).toHaveBeenCalledWith({ provider: "slack", pid: process.pid }, "External socket connected");
});
