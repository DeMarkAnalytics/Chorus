// @vitest-environment jsdom
// What someone outside a private project sees of it on the page of an agent they may see and in Schedules, on a real database.
import "@testing-library/jest-dom/vitest";
import { randomUUID } from "node:crypto";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../generated/prisma/client";
import type { UserAuthContext } from "@/types/auth";
import en from "../../../../../messages/en.json";

const state = vi.hoisted(() => ({ db: null as unknown, caller: null as unknown, search: "" }));
vi.mock("@/generated/prisma/client", async () => import("../../../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.caller }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(), getAuthContext: async () => state.caller,
}));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(), useSearchParams: () => new URLSearchParams(state.search),
}));

import { GET as queueRoute } from "@/app/api/agents/[uuid]/queue/route";
import { GET as dashboardRoute } from "@/app/api/agents/dashboard/route";
import { GET as jobRoute } from "@/app/api/at-jobs/[uuid]/route";
import { GET as jobsRoute } from "@/app/api/at-jobs/route";
import { GET as optionsRoute } from "@/app/api/schedules/options/route";
import { GET as schedulesRoute } from "@/app/api/schedules/route";
import { GET as scheduleRoute } from "@/app/api/schedules/[uuid]/route";
import { GET as runsRoute } from "@/app/api/schedules/[uuid]/runs/route";
import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import AgentPage from "../[uuid]/page";

let db: PrismaClient;
let stop: () => Promise<void>;
let member: UserAuthContext;
let outsider: UserAuthContext;
let agentUuid: string;
let hidden: string;
let hiddenSchedule: string;
let hiddenJob: string;
let openSchedule: string;
let movedTask: string;

/** Every name in the private project starts with this word. */
const SECRET = "Secret";

beforeAll(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  ({ db, stop } = await startDatabase());
  state.db = db;
  const { uuid: companyUuid } = await db.company.create({ data: { name: "Example" } });
  const user = async (name: string): Promise<UserAuthContext> => {
    const { uuid } = await db.user.create({ data: { companyUuid, name, oidcSub: randomUUID() } });
    return { type: "user", companyUuid, actorUuid: uuid };
  };
  member = await user("Member");
  outsider = await user("Outsider");
  agentUuid = (await db.agent.create({ data: { companyUuid, name: "Worker", ownerUuid: member.actorUuid, permissions: ["task:write"] } })).uuid;

  const project = async (name: string, visibility: string) =>
    (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: member.actorUuid } })).uuid;
  const open = await project("Open project", "public");
  hidden = await project(`${SECRET} project`, "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: hidden, userUuid: member.actorUuid, role: "admin" } });

  const idea = (await db.idea.create({ data: { companyUuid, projectUuid: hidden, title: `${SECRET} idea`, createdByUuid: member.actorUuid } })).uuid;
  const task = async (title: string, projectUuid: string, status = "assigned", assigneeUuid = agentUuid) =>
    (await db.task.create({ data: {
      companyUuid, projectUuid, title, status, createdByUuid: member.actorUuid, assigneeType: "agent", assigneeUuid,
      assignedAt: new Date(), ideaUuid: projectUuid === hidden ? idea : null,
    } })).uuid;
  const other = (await db.agent.create({ data: { companyUuid, name: "Helper", ownerUuid: member.actorUuid } })).uuid;
  const session = await db.agentSession.create({ data: { companyUuid, agentUuid, name: "session", status: "active", lastActiveAt: new Date() } });
  for (const uuid of [await task(`${SECRET} running task`, hidden, "in_progress"), await task("Open running task", open, "in_progress")]) {
    await db.sessionTaskCheckin.create({ data: { sessionUuid: session.uuid, taskUuid: uuid } });
  }
  // The open task waits for one in the private project, and the private queue task for another.
  const waiting = await task("Open waiting task", open);
  const blocked = await task(`${SECRET} waiting task`, hidden);
  await db.taskDependency.create({ data: { taskUuid: waiting, dependsOnUuid: await task(`${SECRET} blocker`, hidden, "assigned", other) } });
  await db.taskDependency.create({ data: { taskUuid: blocked, dependsOnUuid: await task(`${SECRET} second blocker`, hidden, "assigned", other) } });
  await db.task.update({ where: { uuid: blocked }, data: {
    blockedReason: `${SECRET} reason`, blockedAt: new Date(), blockedByType: "user", blockedByUuid: member.actorUuid,
  } });

  movedTask = await task(`${SECRET} scheduled task`, hidden, "done");
  const recurring = async (name: string, projectUuid: string) => {
    const { uuid } = await db.schedule.create({ data: {
      companyUuid, projectUuid, name, cron: "0 6 * * *", timezone: "UTC", assigneeUuid: agentUuid,
      template: { title: name, acceptanceCriteriaItems: [{ description: name }] },
      lastRunAt: new Date(), lastRunOutcome: "created", lastTaskUuid: movedTask, createdByType: "user", createdByUuid: member.actorUuid,
    } });
    await db.scheduleRun.create({ data: {
      companyUuid, scheduleUuid: uuid, scheduledFor: new Date(), trigger: "cron", outcome: "created", taskUuid: movedTask,
    } });
    return uuid;
  };
  // This run's task was moved into the private project.
  openSchedule = await recurring("Open schedule", open);
  hiddenSchedule = await recurring(`${SECRET} schedule`, hidden);
  const job = async (name: string, projectUuid: string) => (await db.atJob.create({ data: {
    companyUuid, projectUuid, name, runAt: new Date("2099-01-01T00:00:00Z"), timezone: "UTC", assigneeUuid: agentUuid,
    template: { title: name, acceptanceCriteriaItems: [{ description: name }] }, createdByType: "user", createdByUuid: member.actorUuid,
  } })).uuid;
  await job("Open job", open);
  hiddenJob = await job(`${SECRET} job`, hidden);
}, 60_000);
afterAll(() => stop?.());
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

async function openTab(tab: string) {
  cleanup();
  state.search = `tab=${tab}`;
  const { container } = render(<NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    {await AgentPage({ params: Promise.resolve({ uuid: agentUuid }), searchParams: Promise.resolve({ tab }) })}
  </NextIntlClientProvider>);
  return {
    text: container.textContent ?? "",
    links: [...container.querySelectorAll("a")].map((link) => link.getAttribute("href") ?? ""),
  };
}

type Handler = (request: NextRequest, context: { params: Promise<never> }) => Promise<Response>;
async function call(handler: unknown, uuid = "", search = "") {
  const response = await (handler as Handler)(new NextRequest(`http://localhost/api${search}`), { params: Promise.resolve({ uuid } as never) });
  return { status: response.status, body: await response.text() };
}

it.each(["queue", "sessions"])("hides the private project in the %s tab, with its blockers", async (tab) => {
  state.caller = member;
  const seen = await openTab(tab);
  // Proves that the page would show it.
  expect(seen.text).toContain(SECRET);
  expect(seen.links.some((href) => href.includes(hidden))).toBe(true);
  if (tab === "queue") {
    for (const title of [`${SECRET} waiting task`, `${SECRET} blocker`, `${SECRET} reason`]) expect(seen.text).toContain(title);
  }

  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", outsider.actorUuid);
  state.caller = outsider;
  const { text, links } = await openTab(tab);
  expect(screen.getByRole("heading", { name: "Worker" })).toBeVisible();
  expect(text).toContain(tab === "queue" ? "Open waiting task" : "Open running task");
  expect(text).not.toContain(SECRET);
  expect(links.filter((href) => href.includes(hidden))).toEqual([]);
});

it.each(["a plain user", "an allow-listed user"])("hides the private project from %s in every answer of the server", async (who) => {
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", who === "a plain user" ? "" : outsider.actorUuid);
  const reads = [
    ...(who === "a plain user" ? [] : [[queueRoute, agentUuid] as const]), [dashboardRoute], [schedulesRoute], [optionsRoute], [jobsRoute],
    [scheduleRoute, openSchedule], [runsRoute, openSchedule],
  ] as const;
  state.caller = member;
  for (const handler of [queueRoute, schedulesRoute, optionsRoute, jobsRoute]) {
    expect((await call(handler, handler === queueRoute ? agentUuid : "")).body).toContain(SECRET);
  }

  state.caller = outsider;
  if (who === "a plain user") expect((await call(queueRoute, agentUuid)).status).toBe(404);
  for (const [handler, uuid] of reads) {
    const { status, body } = await call(handler, uuid);
    expect(status).toBe(200);
    expect(body).not.toContain(SECRET);
  }
  for (const [handler, uuid] of [[schedulesRoute], [optionsRoute], [jobsRoute], [scheduleRoute, openSchedule], [runsRoute, openSchedule]] as const) {
    const { body } = await call(handler, uuid);
    // Neither the project nor a link to the task that moved into it.
    expect(body).not.toContain(hidden);
    expect(body).not.toContain(movedTask);
  }
  for (const [handler, uuid] of [[scheduleRoute, hiddenSchedule], [runsRoute, hiddenSchedule], [jobRoute, hiddenJob]] as const) {
    const { status, body } = await call(handler, uuid);
    expect(status).toBe(404);
    expect(body).not.toContain(SECRET);
  }
  for (const handler of [schedulesRoute, jobsRoute]) {
    expect((await call(handler, "", `?projectUuid=${hidden}`)).status).toBeGreaterThanOrEqual(403);
  }
});
