// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";
import { NotificationPopup } from "@/components/notification-popup";
import { NotificationProvider } from "@/contexts/notification-context";
import type { PrismaClient } from "@/generated/prisma/client";
import { eventBus } from "@/lib/event-bus";
import { list } from "@/services/notification.service";
import { clearTaskBlock, pollTaskBlocks, setTaskBlock } from "@/services/task-block.service";
import { createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";

const mocks = vi.hoisted(() => ({
  db: null as PrismaClient | null,
  channel: "",
  authFetch: vi.fn(),
  toast: vi.fn<(title: string, options: { description: ReactNode; action: { onClick: () => void } }) => void>(),
  router: { push: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ get prisma() { return mocks.db; } }));
vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => mocks.router }));
vi.mock("sonner", () => ({ toast: mocks.toast }));
vi.mock("@/contexts/dashboard-event-context", async () => {
  const { eventBus } = await import("@/lib/event-bus");
  const context = { subscribe(listener: (event: unknown) => void) {
    const channel = mocks.channel;
    eventBus.on(channel, listener);
    return () => { eventBus.off(channel, listener); };
  } };
  return { useDashboardEventsOptional: () => context, useDashboardEvents: () => context };
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const locales = { en, ja, ko, zh };
it.each(Object.entries(locales))("%s translates all task-block notification text", (_, { notifications }) => {
  expect(notifications.types.task_waits_for_you).toMatch(/\S/);
  expect(notifications.types.task_unblocked).toMatch(/\S/);
  expect(notifications.taskUnblockedAtEndTime).toMatch(/\S/);
  expect(notifications.taskSetStillWaiting).toMatch(/\S/);
});

describe("task-block notices from storage and live delivery", { timeout: 30_000 }, () => {
  let backend: Awaited<ReturnType<typeof startDatabase>>;
  let world: World;

  beforeAll(async () => {
    backend = await startDatabase();
    mocks.db = backend.db;
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await backend?.stop();
  }, 60_000);

  beforeEach(async () => {
    vi.clearAllMocks();
    world = await createWorld(backend.db);
    await backend.db.projectMember.create({
      data: { companyUuid: world.companyUuid, projectUuid: world.projectUuid, userUuid: world.outsider.actorUuid, role: "viewer" },
    });
    mocks.channel = `notification:user:${world.outsider.actorUuid}`;
    mocks.authFetch.mockImplementation(async (url: string, options?: RequestInit) => {
      const params = new URL(url, "http://localhost").searchParams;
      const data = options?.method && options.method !== "GET" ? {} : await list({
        companyUuid: world.companyUuid,
        recipientType: "user",
        recipientUuid: world.outsider.actorUuid,
        auth: world.outsider,
        take: params.get("take") === "0" ? 0 : 20,
      });
      return { ok: true, json: async () => ({ success: true, data }) };
    });
  });

  it.each([
    { event: "set", label: "This task waits for you", sender: "person", tab: "overview" },
    { event: "clear", label: "This task was unblocked", sender: "person", tab: "activity" },
    { event: "expire", label: "This task was unblocked when its block expired", sender: "Chorus", tab: "activity" },
  ])("shows the action, reason and sender in the popup and toast on $event", async ({ event, label, sender, tab }) => {
    const reason = "<b>Waiting for samples</b>\nfrom the lab";
    const displayedReason = "<b>Waiting for samples</b> from the lab";
    const title = "Prepare samples";
    const task = await backend.db.task.create({ data: {
      companyUuid: world.companyUuid, projectUuid: world.projectUuid, title, createdByUuid: world.person.actorUuid,
      status: "assigned", assigneeType: "user", assigneeUuid: world.outsider.actorUuid,
    } });
    const until = new Date(Date.now() + 60_000);
    if (event !== "set") {
      await setTaskBlock(world.person, task.uuid, { reason, until: until.toISOString() });
    }
    function view(child: ReactNode) {
      return <NextIntlClientProvider locale="en" messages={en} timeZone="UTC"><NotificationProvider>{child}</NotificationProvider></NextIntlClientProvider>;
    }

    const app = render(view(null));
    await act(async () => {
      if (event === "set") {
        await setTaskBlock(world.person, task.uuid, {
          reason, waitingOn: { type: "user", uuid: world.outsider.actorUuid },
        });
      } else if (event === "clear") {
        await clearTaskBlock(world.person, task.uuid);
      } else {
        await pollTaskBlocks(until);
      }
    });

    expect(mocks.toast).toHaveBeenCalledTimes(1);
    const [toastTitle, toast] = mocks.toast.mock.calls[0];
    expect(toastTitle).toBe(title);
    const toastView = render(<>{toast.description}</>);
    expect(within(toastView.container).getByText(`${sender} · ${label}`)).toBeTruthy();
    expect(within(toastView.container).getByText(displayedReason)).toBeTruthy();
    toast.action.onClick();
    const path = `/projects/${world.projectUuid}/tasks/${task.uuid}?tab=${tab}`;
    expect(mocks.router.push).toHaveBeenLastCalledWith(path);
    toastView.unmount();

    app.rerender(view(<NotificationPopup onClose={vi.fn()} />));
    const row = (await screen.findByText(label)).closest("button")!;
    expect(within(row).getByText(title)).toBeTruthy();
    expect(within(row).getByText(displayedReason)).toBeTruthy();
    expect(within(row).getByText(`${sender} · Just now`)).toBeTruthy();
    fireEvent.click(row);
    expect(mocks.router.push).toHaveBeenLastCalledWith(path);
    expect(mocks.router.push).toHaveBeenCalledTimes(2);
  });
});
