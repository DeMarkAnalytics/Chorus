// A finished task outside the list's 1,000 rows and hidden from the board is read, then reopened,
// and the board shows it in To Do. Runs the real route, action and services on an in-memory database.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../../../../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../../../../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: async () => state.auth,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { callRoute, createWorld, startDatabase, type World } from "@/services/design-plugins/__tests__/design-database-kit";
import { listTasks } from "@/services/task.service";
import { GET } from "@/app/api/tasks/[uuid]/route";
import { fetchBoardTasksAction, moveTaskToColumnAction } from "../actions";

const LIST_ROWS = 1000;
let db: PrismaClient;
let stop: (() => Promise<void>) | undefined;
let world: World;
let stranger: World["person"];
let hidden: string;
let openProject: { projectUuid: string; task: string };

/** The read the tasks page uses for a selected task that its list does not hold. */
function readTask(auth: unknown, uuid = hidden) {
  state.auth = auth;
  return callRoute(GET, { uuid }, undefined, "GET");
}
async function readBoard(auth: unknown) {
  state.auth = auth;
  const board = await fetchBoardTasksAction(world.projectUuid, null);
  if (!board.success) throw new Error(board.error);
  return { cards: board.data.tasks.map(({ uuid, status }) => ({ uuid, status })), hiddenDoneCount: board.data.hiddenDoneCount };
}

beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
  world = await createWorld(db);
  const { companyUuid, projectUuid, person } = world;
  const { uuid: otherCompany } = await db.company.create({ data: { name: "elsewhere" } });
  const { uuid: strangerUuid } = await db.user.create({ data: { companyUuid: otherCompany, name: "stranger", oidcSub: "stranger" } });
  stranger = { ...person, companyUuid: otherCompany, actorUuid: strangerUuid };

  // Finished a month ago, so past the project's Done window, and older than every row the list returns.
  const finished = new Date(Date.now() - 30 * 86_400_000);
  const task = { companyUuid, projectUuid, status: "done", completedAt: finished, createdByUuid: person.actorUuid };
  ({ uuid: hidden } = await db.task.create({ data: { ...task, title: "Finished first", createdAt: new Date("2020-01-01") } }));
  await db.task.createMany({ data: Array.from({ length: LIST_ROWS }, (_, index) => ({ ...task, title: `Later ${index}` })) });

  // A public project, which every user of its own company may read.
  const { uuid: openProjectUuid } = await db.project.create({ data: { companyUuid, name: "open", visibility: "public", createdByUuid: person.actorUuid } });
  const { uuid: openTask } = await db.task.create({ data: { ...task, projectUuid: openProjectUuid, title: "Finished in the open" } });
  openProject = { projectUuid: openProjectUuid, task: openTask };
}, 120_000);

afterAll(() => stop?.());

describe("a hidden finished task on a project with more than 1,000 tasks", () => {
  it("is in neither the list's rows nor the board", async () => {
    const { tasks, total } = await listTasks({ companyUuid: world.companyUuid, projectUuid: world.projectUuid, skip: 0, take: LIST_ROWS, viewer: world.person });
    expect([tasks.length, total]).toEqual([LIST_ROWS, LIST_ROWS + 1]);
    expect(tasks.some((task) => task.uuid === hidden)).toBe(false);
    expect(await readBoard(world.person)).toEqual({ cards: [], hiddenDoneCount: LIST_ROWS + 1 });
  });

  it("is read by a project member, with the project it belongs to", async () => {
    expect(await readTask(world.person)).toMatchObject({
      status: 200,
      body: { success: true, data: { uuid: hidden, status: "done", project: { uuid: world.projectUuid } } },
    });
  });

  it.each([
    ["a user outside the private project", () => world.outsider],
    ["a user of another company", () => stranger],
  ])("is not read or reopened by %s", async (_label, viewer) => {
    const { status, body } = await readTask(viewer());
    expect(status).toBe(404);
    expect(body.data).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("Finished first");
    expect(await moveTaskToColumnAction(hidden, "todo", world.projectUuid, "done")).toMatchObject({ success: false });
    expect((await db.task.findUniqueOrThrow({ where: { uuid: hidden } })).status).toBe("done");
  });

  it("keeps a public project's task from a user of another company", async () => {
    expect((await readTask(world.outsider, openProject.task)).status).toBe(200);
    const { status, body } = await readTask(stranger, openProject.task);
    expect(status).toBe(404);
    expect(JSON.stringify(body)).not.toContain("Finished in the open");
    expect(await moveTaskToColumnAction(openProject.task, "todo", openProject.projectUuid, "done")).toMatchObject({ success: false });
    expect((await db.task.findUniqueOrThrow({ where: { uuid: openProject.task } })).status).toBe("done");
  });

  it("shows in To Do on the board after Reopen", async () => {
    state.auth = world.person;
    expect(await moveTaskToColumnAction(hidden, "todo", world.projectUuid, "done")).toEqual({ success: true });
    // The board's To Do column holds open and assigned tasks.
    expect(await readBoard(world.person)).toEqual({ cards: [{ uuid: hidden, status: "open" }], hiddenDoneCount: LIST_ROWS });
    expect((await readTask(world.person)).body.data.status).toBe("open");
  });
});
