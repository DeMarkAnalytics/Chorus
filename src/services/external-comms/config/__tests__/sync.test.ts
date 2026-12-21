import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), start: vi.fn() }));
vi.mock("@/lib/logger", async importOriginal => {
  const quiet = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: () => quiet };
  return { ...(await importOriginal<typeof import("@/lib/logger")>()), default: quiet };
});
vi.mock("@/lib/prisma", () => ({ prisma: { externalProviderConfig: { findUnique: mocks.findUnique } } }));
vi.mock("../../index", () => ({ startExternalComms: mocks.start }));
vi.mock("../../slack", async importOriginal => ({ ...(await importOriginal<typeof import("../../slack")>()), verifySlackTokens: vi.fn() }));

beforeEach(() => {
  vi.stubEnv("EXTERNAL_COMMS_SLACK_ENABLED", undefined);
  vi.stubEnv("CHORUS_SECRETS_KEY", undefined);
  vi.resetModules();
});
afterEach(() => {
  const state = (globalThis as { chorusExternalConfigSync?: { timer: NodeJS.Timeout } }).chorusExternalConfigSync;
  if (state) clearInterval(state.timer);
  Reflect.deleteProperty(globalThis, "chorusExternalConfigSync");
  Reflect.deleteProperty(globalThis, "chorusSlackSettings");
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("applies stored settings at boot and starts the runner without the env flag", async () => {
  mocks.findUnique.mockResolvedValue({ provider: "slack", values: { watchdogErrorStorm: 4 }, secrets: {}, updatedAt: new Date(1) });
  const { startExternalCommsConfigSync } = await import("../sync");
  const { slackSettings } = await import("../../slack-settings");
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(4);
  expect(mocks.start).toHaveBeenCalled();
});

it("falls back to env settings when the database cannot be read", async () => {
  mocks.findUnique.mockRejectedValue(new Error("no table"));
  const { startExternalCommsConfigSync } = await import("../sync");
  const { slackSettings } = await import("../../slack-settings");
  await startExternalCommsConfigSync();
  expect(slackSettings().enabled).toBe(false);
  expect(mocks.start).toHaveBeenCalled();
});

it("ignores a stored config that fails validation", async () => {
  mocks.findUnique.mockResolvedValue({ provider: "slack", values: { watchdogErrorStorm: -1 }, secrets: {}, updatedAt: new Date(2) });
  const { startExternalCommsConfigSync } = await import("../sync");
  const { slackSettings } = await import("../../slack-settings");
  await startExternalCommsConfigSync();
  expect(slackSettings().watchdog.errorStormCount).toBe(20);
});
