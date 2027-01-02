/**
 * Tests for src/instrumentation.ts#register() — the Next.js startup hook.
 *
 * Startup services are mocked to avoid network connections and timers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const warnOnInsecureNextAuthSecret = vi.fn();
const warnOnMalformedNextAuthUrl = vi.fn();
const listenerLoaded = vi.fn();
const startScheduler = vi.fn();
const startNotificationListener = vi.fn();
const startTaskAssignmentRecovery = vi.fn();
const startPendingDigestScheduler = vi.fn();
const startExternalCommsConfigSync = vi.fn().mockResolvedValue(undefined);
const startDesignPlugins = vi.fn();
const startPullRequestRefresh = vi.fn();
const reportEnvironmentTokens = vi.fn().mockResolvedValue(undefined);
const startSwarmSweeper = vi.fn();

vi.mock("@/lib/secret-check", () => ({
  warnOnInsecureNextAuthSecret,
}));
vi.mock("@/lib/public-url-check", () => ({ warnOnMalformedNextAuthUrl }));

vi.mock("@/services/notification-listener", () => {
  listenerLoaded();
  return { startNotificationListener, startTaskAssignmentRecovery };
});

vi.mock("@/services/scheduler", () => ({ startScheduler }));
vi.mock("@/services/pending-digest.service", () => ({
  startPendingDigestScheduler,
}));

vi.mock("@/services/external-comms/config/sync", () => ({ startExternalCommsConfigSync }));
vi.mock("@/services/design-plugins", () => ({ startDesignPlugins }));
vi.mock("@/services/idea-branches/refresh", () => ({ startPullRequestRefresh }));
vi.mock("@/services/git-hosts/environment", () => ({ reportEnvironmentTokens }));

const originalSlackFlag = process.env.EXTERNAL_COMMS_SLACK_ENABLED;
vi.mock("@/services/swarm-dispatch.service", () => ({
  startSwarmSweeper,
}));

const originalRuntime = process.env.NEXT_RUNTIME;

function restoreRuntime() {
  if (originalRuntime === undefined) {
    delete process.env.NEXT_RUNTIME;
  } else {
    process.env.NEXT_RUNTIME = originalRuntime;
  }
}

describe("instrumentation.register", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    delete process.env.EXTERNAL_COMMS_SLACK_ENABLED;
  });

  afterEach(() => {
    restoreRuntime();
    if (originalSlackFlag === undefined) {
      delete process.env.EXTERNAL_COMMS_SLACK_ENABLED;
    } else {
      process.env.EXTERNAL_COMMS_SLACK_ENABLED = originalSlackFlag;
    }
  });

  it("warns about insecure secret and starts the listener before recovery and the Node.js scheduler", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const order: string[] = [];
    warnOnInsecureNextAuthSecret.mockImplementation(() => order.push("warn"));
    warnOnMalformedNextAuthUrl.mockImplementation(() => order.push("address"));
    startNotificationListener.mockImplementation(() => order.push("listener"));
    startTaskAssignmentRecovery.mockImplementation(() => order.push("assignment recovery"));
    startScheduler.mockImplementation(() => order.push("scheduler"));
    startPendingDigestScheduler.mockImplementation(() => order.push("digest"));
    startSwarmSweeper.mockImplementation(() => order.push("swarm"));

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).toHaveBeenCalledTimes(1);
    expect(warnOnMalformedNextAuthUrl).toHaveBeenCalledTimes(1);
    expect(startNotificationListener).toHaveBeenCalledTimes(1);
    expect(startScheduler).toHaveBeenCalledTimes(1);
    expect(startPendingDigestScheduler).toHaveBeenCalledTimes(1);
    expect(startPullRequestRefresh).toHaveBeenCalledTimes(1);
    expect(reportEnvironmentTokens).toHaveBeenCalledTimes(1);
    expect(startSwarmSweeper).not.toHaveBeenCalled(); // swarm is off
    expect(order).toEqual(["warn", "address", "listener", "assignment recovery", "scheduler", "digest"]);
  });

  it("always starts the external comms config sync on Node.js, even without the Slack env flag", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.EXTERNAL_COMMS_SLACK_ENABLED = "false";
    const { register } = await import("@/instrumentation");
    await register();
    expect(startExternalCommsConfigSync).toHaveBeenCalledOnce();

    startExternalCommsConfigSync.mockClear();
    process.env.NEXT_RUNTIME = "edge";
    await register();
    expect(startExternalCommsConfigSync).not.toHaveBeenCalled();
  });

  it("starts the design plugin registry on Node.js only", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const { register } = await import("@/instrumentation");
    await register();
    expect(startDesignPlugins).toHaveBeenCalledOnce();

    startDesignPlugins.mockClear();
    process.env.NEXT_RUNTIME = "edge";
    await register();
    expect(startDesignPlugins).not.toHaveBeenCalled();
  });

  it("does nothing under the edge runtime", async () => {
    process.env.NEXT_RUNTIME = "edge";

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).not.toHaveBeenCalled();
    expect(warnOnMalformedNextAuthUrl).not.toHaveBeenCalled();
    expect(listenerLoaded).not.toHaveBeenCalled();
    expect(startNotificationListener).not.toHaveBeenCalled();
    expect(startTaskAssignmentRecovery).not.toHaveBeenCalled();
    expect(startScheduler).not.toHaveBeenCalled();
    expect(startPendingDigestScheduler).not.toHaveBeenCalled();
    expect(startPullRequestRefresh).not.toHaveBeenCalled();
    expect(startSwarmSweeper).not.toHaveBeenCalled();
  });

  it("does nothing when NEXT_RUNTIME is unset", async () => {
    delete process.env.NEXT_RUNTIME;

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).not.toHaveBeenCalled();
    expect(warnOnMalformedNextAuthUrl).not.toHaveBeenCalled();
    expect(listenerLoaded).not.toHaveBeenCalled();
    expect(startNotificationListener).not.toHaveBeenCalled();
    expect(startTaskAssignmentRecovery).not.toHaveBeenCalled();
    expect(startScheduler).not.toHaveBeenCalled();
    expect(startPendingDigestScheduler).not.toHaveBeenCalled();
    expect(startSwarmSweeper).not.toHaveBeenCalled();
  });
});
