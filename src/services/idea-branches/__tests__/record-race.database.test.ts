// Records written at the same moment as another record or a delete. Needs row locks, so only on PostgreSQL (RESEARCH_DATABASE_URL).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";
import { countLockWaits, createWorld, startPostgresDatabase, type World } from "../../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn(), on: vi.fn(), off: vi.fn() } }));
// Their messages take locks in the background, which would be counted as a call that waits. Not built from the original: loading it
// here would give the services that it imports the real functions.
vi.mock("@/services/pull-request-review-notice.service", () => ({ startReviewRefresh: vi.fn(), startReviewRefreshOfTasks: vi.fn() }));
vi.mock("@/services/task-set-notice.service", () => ({ startSetRefresh: vi.fn(), startIdeaSetRefresh: vi.fn() }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `idea-branches-race-${process.pid}`;

describe.skipIf(!databaseUrl)("branch records at the same moment as other writes", { timeout: 30_000 }, () => {
  let db: PrismaClient;
  let backend: ReturnType<typeof startPostgresDatabase> | undefined;
  let w: World;
  let ideaUuid: string;
  let taskUuid: string;
  let agent: AgentAuthContext;
  let recordBranch: typeof import("../record.service").recordBranch;
  let service: {
    ideas: typeof import("@/services/idea.service"); tasks: typeof import("@/services/task.service");
    projects: typeof import("@/services/project.service"); companies: typeof import("@/services/company.service");
    proposals: typeof import("@/services/proposal.service"); release: typeof import("@/services/agent-assignment-release.service");
  };

  beforeAll(async () => {
    backend = startPostgresDatabase(databaseUrl!, "idea_branches_race", APP);
    ({ db } = await backend);
    state.db = db;
    ({ recordBranch } = await import("../record.service"));
    service = {
      ideas: await import("@/services/idea.service"), tasks: await import("@/services/task.service"),
      projects: await import("@/services/project.service"), companies: await import("@/services/company.service"),
      proposals: await import("@/services/proposal.service"), release: await import("@/services/agent-assignment-release.service"),
    };
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  beforeEach(async () => {
    w = await createWorld(db);
    agent = await w.newAgent("Builder", ["developer_agent"]);
    const held = { assigneeType: "agent", assigneeUuid: agent.actorUuid };
    ideaUuid = await w.newIdea();
    await db.idea.update({ where: { uuid: ideaUuid }, data: held });
    taskUuid = (await db.task.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Task", ideaUuid, status: "in_progress", createdByUuid: w.person.actorUuid, ...held,
    } })).uuid;
  });

  const record = (target: object = { taskUuid }, input: object = {}) =>
    recordBranch(w.person, target, { repository: "acme/web", branch: "feat/a", ...input });
  const waiters = (count: number) => vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(count), { timeout: 5_000, interval: 10 });

  /** Starts the calls in order while the row is locked, each once the one before waits for a lock. `meanwhile` runs before the row is released. */
  async function together(table: "Project" | "Idea" | "Proposal", uuid: string, calls: (() => Promise<unknown>)[], meanwhile?: (tx: Prisma.TransactionClient) => Promise<unknown>) {
    let settled: Promise<PromiseSettledResult<unknown>[]> | undefined;
    const started: Promise<unknown>[] = [];
    await db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT 1 AS locked FROM "${table}" WHERE "uuid" = $1 FOR UPDATE`, uuid);
      for (const call of calls) {
        started.push(call());
        settled = Promise.allSettled(started);
        await waiters(started.length);
      }
      await meanwhile?.(tx);
    }, { timeout: 15_000 });
    return settled!;
  }

  const orphans = async () => {
    const [{ count }] = await db.$queryRaw<{ count: number }[]>`SELECT (
      (SELECT COUNT(*) FROM "IdeaRepository" r WHERE NOT EXISTS (SELECT 1 FROM "Idea" i WHERE i."uuid" = r."ideaUuid"))
      + (SELECT COUNT(*) FROM "IdeaBranch" b WHERE NOT EXISTS (SELECT 1 FROM "IdeaRepository" r WHERE r."uuid" = b."repositoryUuid"))
      + (SELECT COUNT(*) FROM "IdeaBranchTask" l WHERE NOT EXISTS (SELECT 1 FROM "Task" t WHERE t."uuid" = l."taskUuid")
          OR NOT EXISTS (SELECT 1 FROM "IdeaBranch" b WHERE b."uuid" = l."branchUuid")))::int AS count`;
    return count;
  };

  it.each([
    ["branch", {}],
    ["pull request", { pullRequestUrl: "https://github.com/acme/web/pull/1", status: "open" }],
  ])("two calls that record the same %s at once leave one record", async (_name, input) => {
    const results = await together("Project", w.projectUuid, [() => record({ taskUuid }, input), () => record({ ideaUuid }, input), () => record({ taskUuid }, input)]);
    expect(new Set(results.map((result) => (result.status === "fulfilled" ? (result.value as { uuid: string }).uuid : result.reason)))).toHaveProperty("size", 1);
    expect(await db.ideaRepository.count({ where: { ideaUuid } })).toBe(1);
    expect(await db.ideaBranch.findMany({ where: { repository: { ideaUuid } }, include: { tasks: true } })).toMatchObject([{ tasks: [{ taskUuid }] }]);
  });

  // The row that both sides lock first, and whether the record survives when it was written before the delete.
  const deletes = [
    { name: "idea", row: "Idea" as const, remove: () => service.ideas.deleteIdea(ideaUuid), survives: false },
    { name: "task", row: "Project" as const, remove: () => service.tasks.deleteTask(taskUuid), survives: true },
    { name: "project", row: "Project" as const, remove: () => service.projects.deleteProject(w.companyUuid, w.projectUuid, w.person), survives: false },
  ];
  const targets = [{ target: "task", of: () => ({ taskUuid }) }, { target: "idea", of: () => ({ ideaUuid }) }];
  it.each(deletes.flatMap((entry) => targets.flatMap((target) => [true, false].map((recordFirst) => ({ ...entry, ...target, recordFirst })))))(
    "deleting the $name leaves no orphan and doesn't deadlock with a record for the $target (record first: $recordFirst)",
    async ({ name, row, remove, survives, target, of, recordFirst }) => {
      const recording = () => record(of());
      const results = await together(row, row === "Idea" ? ideaUuid : w.projectUuid, recordFirst ? [recording, remove] : [remove, recording]);
      const [recorded, removed] = recordFirst ? results : [...results].reverse();
      expect(removed.status).toBe("fulfilled");
      if (recordFirst || (name === "task" && target === "idea")) expect(recorded.status).toBe("fulfilled");
      else expect(recorded).toMatchObject({ status: "rejected", reason: { name: "ProjectNotFoundError" } });
      expect(await orphans()).toBe(0);
      expect(await db.ideaBranch.count({ where: { companyUuid: w.companyUuid } })).toBe(survives && recorded.status === "fulfilled" ? 1 : 0);
    },
  );

  it.each([
    ["the idea moved", (tx: Prisma.TransactionClient, other: string) => tx.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: other } })],
    ["the task moved", (tx: Prisma.TransactionClient, other: string) => tx.task.update({ where: { uuid: taskUuid }, data: { projectUuid: other } })],
    ["the task was linked to another idea", async (tx: Prisma.TransactionClient) => tx.task.update({ where: { uuid: taskUuid }, data: { ideaUuid: await w.newIdea() } })],
  ])("refuses, without naming the new place, when %s while the record waited", async (_name, change) => {
    const other = await w.newProject("other");
    const [result] = await together("Project", w.projectUuid, [() => record()], (tx) => change(tx, other));
    expect(result).toMatchObject({ status: "rejected", reason: { status: 409, message: "The idea or task changed at the same moment. Read it again, then try again." } });
    expect(await db.ideaRepository.count({ where: { companyUuid: w.companyUuid } })).toBe(0);
  });

  it.each([true, false])("moving the idea takes its records along and doesn't deadlock with a record (record first: %s)", async (recordFirst) => {
    const other = await w.newProject("other");
    const move = () => service.ideas.moveIdea(w.companyUuid, ideaUuid, other, w.person.actorUuid);
    const results = await together("Idea", ideaUuid, recordFirst ? [record, move] : [move, record]);
    const [recorded, moved] = recordFirst ? results : [...results].reverse();
    expect(moved).toMatchObject({ status: "fulfilled" });
    if (recordFirst) expect(recorded).toMatchObject({ status: "fulfilled" });
    else expect(recorded).toMatchObject({ status: "rejected", reason: { status: 409, message: "The idea or task changed at the same moment. Read it again, then try again." } });
    expect(await db.idea.findUnique({ where: { uuid: ideaUuid } })).toMatchObject({ projectUuid: other });
    expect(await db.ideaBranch.count({ where: { repository: { ideaUuid }, tasks: { some: { taskUuid } } } })).toBe(recordFirst ? 1 : 0);
  });

  it("deleting a task waits for a write that holds the task, also when it has moved to another project", async () => {
    const other = await w.newProject("other");
    let removal: Promise<unknown> | undefined;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM "Task" WHERE "uuid" = ${taskUuid} FOR UPDATE`;
      removal = service.tasks.deleteTask(taskUuid);
      await waiters(1);
      const repository = await tx.ideaRepository.create({ data: { companyUuid: w.companyUuid, ideaUuid, hostId: "github", repo: "a/b", repoKey: "a/b", url: "u", addedByType: "user", addedByUuid: "x" } });
      await tx.ideaBranch.create({ data: { companyUuid: w.companyUuid, repositoryUuid: repository.uuid, branch: "x", tasks: { create: { taskUuid } } } });
      await tx.task.update({ where: { uuid: taskUuid }, data: { projectUuid: other } });
    }, { timeout: 15_000 });
    await removal;
    expect(await orphans()).toBe(0);
  });

  it.each([
    ["deleting an idea", () => service.ideas.deleteIdea(ideaUuid)],
    ["releasing an agent's work", () => db.$transaction((tx) => service.release.releaseAgentAssignments(w.companyUuid, agent.actorUuid, w.person.actorUuid, tx as never))],
    ["revoking a proposal", async () => {
      const proposalUuid = await w.newProposal([ideaUuid], { status: "approved" });
      await db.task.update({ where: { uuid: taskUuid }, data: { proposalUuid, ideaUuid: null } });
      return service.proposals.revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
    }],
    ["deleting a company", async () => service.companies.deleteCompany((await db.company.findUniqueOrThrow({ where: { uuid: w.companyUuid } })).id)],
  ])("%s locks the idea before its tasks", async (_name, act) => {
    const [result] = await together("Idea", ideaUuid, [act], async () => {
      // Fails at once when the call under test already holds the task.
      await expect(db.$queryRaw`SELECT 1 AS free FROM "Task" WHERE "uuid" = ${taskUuid} FOR UPDATE NOWAIT`).resolves.toEqual([{ free: 1 }]);
    });
    expect(result).toMatchObject({ status: "fulfilled" });
  });

  describe("a proposal that lists the repository", () => {
    let proposalUuid: string;
    const approve = () => service.proposals.approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user");
    const revoke = () => service.proposals.revokeProposal(proposalUuid, w.companyUuid, w.person.actorUuid);
    const repositories = () => db.ideaRepository.findMany({ where: { companyUuid: w.companyUuid }, include: { branches: true } });

    beforeEach(async () => {
      proposalUuid = await w.newProposal([ideaUuid], { status: "draft" });
      await service.proposals.setProposalRepositories(proposalUuid, w.companyUuid, ["acme/web", "acme/unused"]);
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "pending" } });
    });

    it("keeps both repositories when two people add one at once", async () => {
      await db.proposal.update({ where: { uuid: proposalUuid }, data: { status: "draft" } });
      const add = (repo: string) => () => service.proposals.addProposalRepository(proposalUuid, w.companyUuid, repo);
      await together("Proposal", proposalUuid, [add("acme/api"), add("acme/ios")]);
      const { repositories } = (await service.proposals.getProposal(w.companyUuid, proposalUuid))!;
      expect(repositories.map(({ repo }) => repo)).toEqual(["acme/web", "acme/unused", "acme/api", "acme/ios"]);
    });

    it.each([true, false])("revoking keeps a repository only if its branch was recorded before (record first: %s)", async (recordFirst) => {
      await approve();
      const task = await db.task.findFirstOrThrow({ where: { proposalUuid } });
      const recording = () => record({ taskUuid: task.uuid });
      const results = await together("Idea", ideaUuid, recordFirst ? [recording, revoke] : [revoke, recording]);
      expect(results).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
      expect(await repositories()).toMatchObject([{ repo: "acme/web", proposalUuid: recordFirst ? proposalUuid : null, branches: [{ branch: "feat/a" }] }]);
      expect(await orphans()).toBe(0);
    });

    it.each(["approve", "revoke"])("%s locks the new project when the proposal moved while it waited", async (action) => {
      if (action === "revoke") await approve();
      const other = await w.newProject("other");
      let acted: Promise<unknown> | undefined;
      await db.$transaction(async (held) => {
        await held.$queryRaw`SELECT 1 AS locked FROM "Project" WHERE "uuid" = ${other} FOR UPDATE`;
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 AS locked FROM "Proposal" WHERE "uuid" = ${proposalUuid} FOR UPDATE`;
          acted = Promise.allSettled([action === "approve" ? approve() : revoke()]);
          await waiters(1);
          await tx.proposal.update({ where: { uuid: proposalUuid }, data: { projectUuid: other } });
          await tx.idea.update({ where: { uuid: ideaUuid }, data: { projectUuid: other } });
        }, { timeout: 15_000 });
        await waiters(1);
        expect(await db.proposal.findUnique({ where: { uuid: proposalUuid } })).toMatchObject({ status: action === "approve" ? "pending" : "approved" });
      }, { timeout: 15_000 });
      expect(await acted).toMatchObject([{ status: "fulfilled" }]);
      expect(await repositories()).toHaveLength(action === "approve" ? 2 : 0);
    });

    it.each([true, false])("approving and recording leave one repository, with the origin of the first (record first: %s)", async (recordFirst) => {
      const results = await together("Idea", ideaUuid, recordFirst ? [record, approve] : [approve, record]);
      expect(results).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
      const found = await repositories();
      expect(found).toHaveLength(2);
      expect(found.find(({ repo }) => repo === "acme/web")).toMatchObject({ proposalUuid: recordFirst ? null : proposalUuid, branches: [{ branch: "feat/a" }] });
    });

    it.each(["approve", "revoke"].flatMap((action) => [true, false].map((actionFirst) => ({ action, actionFirst }))))(
      "moving the idea and $action both succeed (it starts first: $actionFirst)",
      async ({ action, actionFirst }) => {
        if (action === "revoke") await approve();
        const act = action === "approve" ? approve : revoke;
        const other = await w.newProject("other");
        const move = () => service.ideas.moveIdea(w.companyUuid, ideaUuid, other, w.person.actorUuid);
        const results = await together("Idea", ideaUuid, actionFirst ? [act, move] : [move, act]);
        expect(results).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
        expect(await db.proposal.findUnique({ where: { uuid: proposalUuid } })).toMatchObject({ projectUuid: other, status: action === "approve" ? "approved" : "draft" });
        expect(await repositories()).toHaveLength(action === "approve" ? 2 : 0);
        expect(await db.task.count({ where: { proposalUuid, projectUuid: { not: other } } })).toBe(0);
      },
    );

    it.each(["approve", "revoke"].flatMap((action) => [true, false].map((actionFirst) => ({ action, actionFirst }))))(
      "deleting the project doesn't deadlock with $action (it starts first: $actionFirst)",
      async ({ action, actionFirst }) => {
        if (action === "revoke") await approve();
        const act = action === "approve" ? approve : revoke;
        const remove = () => service.projects.deleteProject(w.companyUuid, w.projectUuid, w.person);
        const results = await together("Idea", ideaUuid, actionFirst ? [act, remove] : [remove, act]);
        const [acted, removed] = actionFirst ? results : [...results].reverse();
        expect(removed).toMatchObject({ status: "fulfilled" });
        expect(JSON.stringify(acted) + (acted.status === "rejected" ? String(acted.reason) : "")).not.toMatch(/deadlock|40P01|P2034/);
        expect(await repositories()).toEqual([]);
        expect(await db.task.count({ where: { projectUuid: w.projectUuid } })).toBe(0);
      },
    );
  });
});
