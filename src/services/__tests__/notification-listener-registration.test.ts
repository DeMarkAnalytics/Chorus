// The production build bundles notification-listener.ts more than once, and every copy shares the
// process-wide event bus. Loads the real module twice on the real bus to reproduce that.
import { expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

it("registers one activity handler however many copies of the module are started", async () => {
  const { eventBus } = await import("@/lib/event-bus");
  const first = await import("@/services/notification-listener");
  vi.resetModules();
  const second = await import("@/services/notification-listener");

  expect(second.startNotificationListener).not.toBe(first.startNotificationListener);
  expect((await import("@/lib/event-bus")).eventBus).toBe(eventBus);
  expect(eventBus.listenerCount("activity")).toBe(0);

  first.startNotificationListener();
  second.startNotificationListener();
  expect(eventBus.listenerCount("activity")).toBe(1);
}, 30_000); // Loading the module graph twice can pass the 5 s default on a busy runner.
