/**
 * A task that waits for a task in another project: who hears about a change there, and what they read next.
 * Runs the real services, event bus and event stream on an in-memory database.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PrismaClient } from "../../generated/prisma/client";
import type { UserAuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, streams: new WeakMap<object, unknown>() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  getAuthContext: async (request: object) => state.streams.get(request) ?? null,
}));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { startDatabase } from "@/services/design-plugins/__tests__/design-database-kit";
import { eventBus } from "@/lib/event-bus";
import { visibleUnresolvedLinks } from "@/lib/task-links";
import { deleteTask, updateTask } from "@/services/task.service";
import { closeProposal, deleteProposal, revokeProposal } from "@/services/proposal.service";
import { fetchBoardTasksAction, fetchTasksAction } from "@/app/(dashboard)/projects/[uuid]/tasks/actions";
import { GET } from "@/app/api/events/route";

let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let companyUuid: string;
let insider: UserAuthContext;
let outsider: UserAuthContext;
let open: string;
let secret: string;
let waiting: string;
let dependency: string;
const streams: AbortController[] = [];

const newTask = async (projectUuid: string, title: string, extra: object = {}) =>
  (await db.task.create({ data: { companyUuid, projectUuid, title, createdByUuid: insider.actorUuid, ...extra } })).uuid;
const waitsFor = (taskUuid: string, dependsOnUuid: string) => db.taskDependency.create({ data: { taskUuid, dependsOnUuid } });

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  companyUuid = (await db.company.create({ data: { name: "waiting" } })).uuid;
  const user = async (name: string): Promise<UserAuthContext> => ({
    type: "user", companyUuid, actorUuid: (await db.user.create({ data: { companyUuid, name, oidcSub: name } })).uuid,
  });
  // The first user of a company is an automatic admin of some projects, so neither viewer is the first.
  await user("first");
  insider = await user("insider");
  outsider = await user("outsider");
}, 60_000);
afterAll(() => stop?.());

// `waiting` is in a project that both can see. `dependency` is in one that only the insider can see.
beforeEach(async () => {
  const project = async (name: string, visibility: string) =>
    (await db.project.create({ data: { companyUuid, name, visibility, createdByUuid: insider.actorUuid } })).uuid;
  open = await project("open", "public");
  secret = await project("secret project", "private");
  await db.projectMember.create({ data: { companyUuid, projectUuid: secret, userUuid: insider.actorUuid, role: "admin" } });
  waiting = await newTask(open, "waiting task");
  dependency = await newTask(secret, "secret dependency", { status: "to_verify" });
  await waitsFor(waiting, dependency);
});
afterEach(() => {
  for (const stream of streams.splice(0)) stream.abort();
});

/** Opens the event stream of a page and returns what it got since the last call. */
async function openStream(viewer: UserAuthContext, projectUuid = "") {
  const abort = new AbortController();
  streams.push(abort);
  const request = new NextRequest(`http://localhost/api/events${projectUuid && `?projectUuid=${projectUuid}`}`, { signal: abort.signal });
  state.streams.set(request, viewer);
  const reader = (await GET(request)).body!.getReader();
  let received = "";
  void (async () => {
    const decoder = new TextDecoder();
    for (let part = await reader.read(); !part.done; part = await reader.read()) received += decoder.decode(part.value);
  })().catch(() => {});
  await vi.waitFor(() => expect(received).toContain(": connected"));
  received = "";
  return async () => {
    // Anything that is going to arrive was sent before this event of a project that everyone can see.
    const marker = `marker-${crypto.randomUUID()}`;
    eventBus.emitChange({ companyUuid, projectUuid: open, entityType: "document", entityUuid: marker, action: "updated" });
    await vi.waitFor(() => expect(received).toContain(marker));
    const events = received.split("\n\n").filter((line) => line.startsWith("data: ") && !line.includes("marker-"));
    received = "";
    return events.map((line) => JSON.parse(line.slice(6)));
  };
}

const update = (projectUuid: string, entityUuid: string) =>
  ({ companyUuid, projectUuid, entityType: "task", entityUuid, action: "updated" });
const actor = () => ({ actorType: "user", actorUuid: insider.actorUuid, auth: insider });

/** The titles on the blocker line of `waiting`, as the board and the list read them. */
async function blockerLines(viewer: UserAuthContext) {
  state.auth = viewer;
  const [board, list] = await Promise.all([fetchBoardTasksAction(open, null), fetchTasksAction(open)]);
  if (!board.success || !list.success) throw new Error("read failed");
  return [board.data!.tasks, list.data!].map((tasks) =>
    visibleUnresolvedLinks(tasks.find((task) => task.uuid === waiting)!.dependsOn ?? []).map((link) => link.title));
}

it("refreshes the waiting task when its dependency in another project is finished and reopened", async () => {
  // Its own project hears about the dependency itself, so this one gets no event.
  await waitsFor(await newTask(secret, "local waiting task"), dependency);
  const [page, companyWide] = [await openStream(insider, open), await openStream(insider)];
  expect(await blockerLines(insider)).toEqual([["secret dependency"], ["secret dependency"]]);

  await updateTask(dependency, { status: "done" }, actor());
  expect(await page()).toEqual([update(open, waiting)]);
  expect(await companyWide()).toEqual([update(secret, dependency), update(open, waiting)]);
  expect(await blockerLines(insider)).toEqual([[], []]);

  await updateTask(dependency, { status: "in_progress" }, actor());
  expect(await page()).toEqual([update(open, waiting)]);
  expect(await companyWide()).toEqual([update(secret, dependency), update(open, waiting)]);
  expect(await blockerLines(insider)).toEqual([["secret dependency"], ["secret dependency"]]);
});

it("sends nothing at all to a viewer who can't see the project of the dependency", async () => {
  const [page, companyWide] = [await openStream(outsider, open), await openStream(outsider)];
  for (const change of [{ status: "done" }, { status: "in_progress" }, { title: "secret new title" }]) {
    await updateTask(dependency, change, actor());
  }
  await deleteTask(dependency);
  expect(await page()).toEqual([]);
  expect(await companyWide()).toEqual([]);
});

it("does not tell a viewer about a waiting task in a project they can't see", async () => {
  const hidden = await newTask(secret, "secret waiting task");
  const local = await newTask(open, "open dependency", { status: "to_verify" });
  await waitsFor(hidden, local);
  const [outside, inside] = [await openStream(outsider), await openStream(insider)];
  await updateTask(local, { status: "done" }, actor());
  expect(await outside()).toEqual([update(open, local)]);
  expect(await inside()).toEqual([update(open, local), update(secret, hidden)]);
});

it("refreshes the waiting task when the dependency is renamed or deleted, and not for other edits", async () => {
  const page = await openStream(insider, open);
  await updateTask(dependency, { description: "new", title: "secret dependency", priority: "high" }, actor());
  await updateTask(dependency, { title: "secret dependency" });
  await updateTask(dependency, { status: "in_progress" }, actor());
  expect(await page()).toEqual([]);

  await updateTask(dependency, { title: "renamed" }, actor());
  expect(await page()).toEqual([update(open, waiting)]);
  expect(await blockerLines(insider)).toEqual([["renamed"], ["renamed"]]);

  await updateTask(dependency, { status: "done" }, actor());
  expect(await page()).toEqual([update(open, waiting)]);
  await updateTask(dependency, { title: "renamed again" }, actor());
  expect(await page()).toEqual([]);

  await updateTask(dependency, { status: "in_progress" }, actor());
  await page();
  await deleteTask(dependency);
  expect(await page()).toEqual([update(open, waiting)]);
  expect(await blockerLines(insider)).toEqual([[], []]);
});

it.each([
  ["revoked", "approved", false, (uuid: string) => revokeProposal(uuid, companyUuid, insider.actorUuid)],
  ["closed", "pending", true, (uuid: string) => closeProposal(uuid, insider.actorUuid, "not needed")],
  ["deleted", "draft", true, (uuid: string) => deleteProposal(uuid, companyUuid)],
] as const)("refreshes the closed tasks, and the waiting task once, when the proposal of its dependencies is %s", async (_name, status, isDesign, end) => {
  const proposalUuid = (await db.proposal.create({ data: {
    companyUuid, projectUuid: secret, title: "secret proposal", status, inputType: "idea", inputUuids: [], createdByUuid: insider.actorUuid,
  } })).uuid;
  await db.task.update({ where: { uuid: dependency }, data: { proposalUuid, isDesign } });
  const second = await newTask(secret, "second dependency", { proposalUuid, isDesign });
  await waitsFor(waiting, second);
  const [inside, own, outside] = [await openStream(insider, open), await openStream(insider), await openStream(outsider)];
  await end(proposalUuid);
  expect(await inside()).toEqual([update(open, waiting)]);
  const taskEvents = (await own()).filter((event) => event.entityType === "task");
  expect(taskEvents).toHaveLength(3);
  expect(taskEvents).toEqual(expect.arrayContaining([update(secret, dependency), update(secret, second), update(open, waiting)]));
  expect(await outside()).toEqual([]);
  expect(await blockerLines(insider)).toEqual([[], []]);
});
