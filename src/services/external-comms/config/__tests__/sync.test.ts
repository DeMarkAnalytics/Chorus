import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), start: vi.fn() }));
const ROW = (storm: number, at: number) => ({ provider: "slack", values: { watchdogErrorStorm: storm }, secrets: {}, updatedAt: new Date(at) });
vi.mock("@/lib/logger", async importOriginal => {
  const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => quiet };
  return { ...(await importOriginal<typeof import("@/lib/logger")>()), default: quiet };
});
vi.mock("@/lib/prisma", () => ({ prisma: { externalProviderConfig: { findUnique: mocks.findUnique } } }));
vi.mock("../../index", () => ({ startExternalComms: mocks.start }));
vi.mock("../../targets", () => ({ boundCompany: vi.fn(), findTarget: vi.fn() }));
vi.mock("../../providers/slack/adapter", async importOriginal => ({ ...(await importOriginal<typeof import("../../providers/slack/adapter")>()), verifySlackTokens: vi.fn() }));

async function slackSettingsReader() {
  const { commonSettings } = await import("../../registry");
  return () => commonSettings("slack");
}

beforeEach(() => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", undefined);
  vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
  vi.resetModules();
});
afterEach(() => {
  const state = (globalThis as { chorusExternalConfigSync?: { timer: NodeJS.Timeout } }).chorusExternalConfigSync;
  if (state) clearInterval(state.timer);
  Reflect.deleteProperty(globalThis, "chorusExternalConfigSync");
  Reflect.deleteProperty(globalThis, "chorusExternalSettings");
  Reflect.deleteProperty(globalThis, "chorusExternalModules");
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("applies stored settings at boot and starts the runner without the env flag", async () => {
  mocks.findUnique.mockResolvedValue({ provider: "slack", values: { watchdogErrorStorm: 4 }, secrets: {}, updatedAt: new Date(1) });
  const { startExternalCommsConfigSync } = await import("../sync");
  const slackSettings = await slackSettingsReader();
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(4);
  expect(mocks.start).toHaveBeenCalled();
});

it("falls back to env settings when the database cannot be read", async () => {
  mocks.findUnique.mockRejectedValue(new Error("no table"));
  const { startExternalCommsConfigSync } = await import("../sync");
  const slackSettings = await slackSettingsReader();
  await startExternalCommsConfigSync();
  expect(slackSettings().enabled).toBe(false);
  expect(mocks.start).toHaveBeenCalled();
});

it("ignores a stored config that fails validation", async () => {
  mocks.findUnique.mockResolvedValue({ provider: "slack", values: { watchdogErrorStorm: -1 }, secrets: {}, updatedAt: new Date(2) });
  const { startExternalCommsConfigSync } = await import("../sync");
  const slackSettings = await slackSettingsReader();
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(20);
});

it("drops a poll result that a local save overtook", async () => {
  const { startExternalCommsConfigSync } = await import("../sync");
  const slackSettings = await slackSettingsReader();
  const { applySettings } = await import("../../settings");
  const read = Promise.withResolvers<void>();
  mocks.findUnique.mockImplementation(async (args: { select?: unknown }) => {
    if (!args.select) await read.promise;
    return ROW(4, 5);
  });
  const booting = startExternalCommsConfigSync();
  await vi.waitFor(() => expect(mocks.findUnique).toHaveBeenCalledTimes(2));
  // A PUT through this instance commits while the poll is still reading.
  applySettings("slack", { watchdogErrorStorm: 9 });
  read.resolve();
  await booting;
  expect(slackSettings().watchdog.errorStormCount).toBe(9);
});

it("does not stall boot on a slow database read", async () => {
  mocks.findUnique.mockReturnValue(new Promise(() => {}));
  const { startExternalCommsConfigSync } = await import("../sync");
  void startExternalCommsConfigSync();
  expect(mocks.start).not.toHaveBeenCalled();
});

it("falls back to env settings when a stored row becomes unusable, instead of keeping earlier ones", async () => {
  mocks.findUnique.mockResolvedValue(ROW(4, 1));
  const { startExternalCommsConfigSync } = await import("../sync");
  const slackSettings = await slackSettingsReader();
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(4);

  // A later poll finds the stored row unusable (a second boot pass stands in for the next tick).
  mocks.findUnique.mockResolvedValue(ROW(-1, 2));
  const state = (globalThis as { chorusExternalConfigSync?: { timer: NodeJS.Timeout } }).chorusExternalConfigSync!;
  clearInterval(state.timer);
  Reflect.deleteProperty(globalThis, "chorusExternalConfigSync");
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(20);
});
