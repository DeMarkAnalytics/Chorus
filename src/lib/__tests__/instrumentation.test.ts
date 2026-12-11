/**
 * Tests for src/instrumentation.ts#register() — the Next.js startup hook.
 *
 * Startup services are mocked to avoid network connections and timers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const warnOnInsecureNextAuthSecret = vi.fn();
const listenerLoaded = vi.fn();
const startScheduler = vi.fn();
const startTaskAssignmentRecovery = vi.fn();
const startPendingDigestScheduler = vi.fn();

vi.mock("@/lib/secret-check", () => ({
  warnOnInsecureNextAuthSecret,
}));

vi.mock("@/services/notification-listener", () => {
  listenerLoaded();
  return { startTaskAssignmentRecovery };
});

vi.mock("@/services/scheduler", () => ({ startScheduler }));
vi.mock("@/services/pending-digest.service", () => ({
  startPendingDigestScheduler,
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
  });

  afterEach(() => {
    restoreRuntime();
  });

  it("warns about insecure secret and loads the listener before starting the Node.js scheduler", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const order: string[] = [];
    warnOnInsecureNextAuthSecret.mockImplementation(() => order.push("warn"));
    listenerLoaded.mockImplementation(() => order.push("listener"));
    startTaskAssignmentRecovery.mockImplementation(() => order.push("assignment recovery"));
    startScheduler.mockImplementation(() => order.push("scheduler"));
    startPendingDigestScheduler.mockImplementation(() => order.push("digest"));

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).toHaveBeenCalledTimes(1);
    expect(listenerLoaded).toHaveBeenCalledTimes(1);
    expect(startScheduler).toHaveBeenCalledTimes(1);
    expect(startPendingDigestScheduler).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["warn", "listener", "assignment recovery", "scheduler", "digest"]);
  });

  it("does nothing under the edge runtime", async () => {
    process.env.NEXT_RUNTIME = "edge";

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).not.toHaveBeenCalled();
    expect(listenerLoaded).not.toHaveBeenCalled();
    expect(startTaskAssignmentRecovery).not.toHaveBeenCalled();
    expect(startScheduler).not.toHaveBeenCalled();
    expect(startPendingDigestScheduler).not.toHaveBeenCalled();
  });

  it("does nothing when NEXT_RUNTIME is unset", async () => {
    delete process.env.NEXT_RUNTIME;

    const { register } = await import("@/instrumentation");
    await register();

    expect(warnOnInsecureNextAuthSecret).not.toHaveBeenCalled();
    expect(listenerLoaded).not.toHaveBeenCalled();
    expect(startTaskAssignmentRecovery).not.toHaveBeenCalled();
    expect(startScheduler).not.toHaveBeenCalled();
    expect(startPendingDigestScheduler).not.toHaveBeenCalled();
  });
});
