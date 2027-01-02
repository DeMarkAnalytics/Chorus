// The name of an idea's feature branch: who may change it, what fixes it, and where it shows. With RESEARCH_DATABASE_URL
// this runs on PostgreSQL too, where two calls really overlap; PGlite has one connection.
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext, AuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: async () => state.auth }));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: async () => state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), emitPresence: vi.fn(), on: vi.fn(), off: vi.fn() }, controlEventName: (id: string) => `control:${id}`,
}));

import { eventBus } from "@/lib/event-bus";
import { updateIdeaAction } from "@/app/(dashboard)/projects/[uuid]/ideas/actions";
import { GET as getIdeaRoute, PATCH as patchIdeaRoute } from "@/app/api/ideas/[uuid]/route";
import { GET as getTaskBranchesRoute } from "@/app/api/tasks/[uuid]/branches/route";
import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { updateIdea } from "@/services/idea.service";
import { getTaskDelivery } from "@/services/task-delivery.service";
import { updateTask } from "@/services/task.service";
import {
  adminAgent, callRoute, countLockWaits, createWorld, mcpTools, migrationSql, startDatabase, startPostgresDatabase, type World,
} from "../../design-plugins/__tests__/design-database-kit";
import { recordBranch, removeBranchRecord, updateBranchRecord } from "../record.service";
import { listTaskRepositories } from "../view.service";

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `feature-branch-name-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "feature_branch_name", APP), overlaps: true }] : []),
];
const FIXED = { status: 409, details: { reason: "feature_branch_name_fixed" } };
const PERSONS_NAME = { status: 409, message: expect.stringContaining("Ask a person"), details: undefined };
const BAD = ["", "a b", "a;b", "$(x)", "füße", "a..b", "-x", "x.lock", "x/", "HEAD", "a".repeat(201)];
const PR = (number: number) => `https://github.com/acme/web/pull/${number}`;

describe.each(backends)("feature branch name on $name", { timeout: 30_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let agent: AgentAuthContext;
  let uuid: string;
  let suggested: string;

  beforeAll(async () => {
    backend = start();
    ({ db } = await backend);
    state.db = db;
  }, 60_000);
  afterAll(async () => { await (await backend?.catch(() => undefined))?.stop(); }, 60_000);
  beforeEach(async () => {
    w = await createWorld(db);
    agent = await adminAgent(w);
    uuid = await idea();
    suggested = `idea/${uuid.slice(0, 8)}-bulk-export`;
    state.auth = w.person;
  });

  const idea = async (over: Partial<Omit<Prisma.IdeaUncheckedCreateInput, "id">> = {}) => (await db.idea.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Bulk export", status: "elaborated", createdByUuid: w.person.actorUuid,
    useFeatureBranch: true, ...over,
  } })).uuid;
  const task = async (over: Partial<Prisma.TaskUncheckedCreateInput> = {}) => (await db.task.create({ data: {
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Build", createdByUuid: w.person.actorUuid, ideaUuid: uuid, ...over,
  } })).uuid;
  const actorOf = (auth: AuthContext) => ({ actorType: auth.type, actorUuid: auth.actorUuid, auth });
  const edit = (data: Parameters<typeof updateIdea>[2], auth: AuthContext = w.person) => updateIdea(uuid, w.companyUuid, data, actorOf(auth));
  const rename = (featureBranchName: string | null, auth?: AuthContext) => edit({ featureBranchName }, auth);
  const begin = (taskUuid: string) => updateTask(taskUuid, { status: "in_progress" }, actorOf(w.person));
  const record = (branch = "feat/a", more: object = {}, target: object = { ideaUuid: uuid }) => recordBranch(w.person, target, { repository: "acme/web", branch, ...more });
  const shown = async (ideaUuid = uuid) => (await callRoute(getIdeaRoute, { uuid: ideaUuid }, undefined, "GET")).body.data.featureBranchName;
  const tools = () => mcpTools((server) => { registerPmTools(server, agent); registerPublicTools(server, agent); });

  it("suggests a name only while the option is on, and the suggestion follows the title", async () => {
    expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: false });
    expect(JSON.parse((await tools().call("chorus_get_idea", { ideaUuid: uuid })).text).featureBranchName).toEqual(await shown());
    await edit({ title: "Export as CSV" });
    expect(await shown()).toMatchObject({ name: `idea/${uuid.slice(0, 8)}-export-as-csv` });
    await edit({ useFeatureBranch: false });
    expect(await shown()).toBeNull();
    // From the project's default, too.
    await db.project.update({ where: { uuid: w.projectUuid }, data: { featureBranchPerIdea: true } });
    await edit({ useFeatureBranch: null });
    expect(await shown()).toMatchObject({ source: "suggested" });
    expect(await shown(await idea({ isContainer: true }))).toBeNull();
  });

  it("says who set a name, and clearing it goes back to the suggestion", async () => {
    await rename("feat/agent", agent);
    expect(await shown()).toEqual({ name: "feat/agent", source: "agent", fixed: false });
    await rename(null, agent);
    expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: false });
    await rename("feat/agent", agent);
    // A person who confirms an agent's name takes it over.
    await rename("feat/agent");
    expect(await shown()).toEqual({ name: "feat/agent", source: "person", fixed: false });
    await rename(null);
    // The same for the suggestion, which then no longer follows the title.
    await rename(suggested);
    await edit({ title: "Another title" });
    expect(await shown()).toEqual({ name: suggested, source: "person", fixed: false });
    await edit({ title: "Bulk export" });
    await rename(null);
    expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: false });
  });

  it.each(["feat/other", null])("refuses an agent that changes a person's name to %s, and saves nothing else", async (name) => {
    await rename("feat/person");
    await expect(edit({ featureBranchName: name, title: "Changed" }, agent)).rejects.toMatchObject(PERSONS_NAME);
    // The same name is no change.
    await rename("feat/person", agent);
    expect(await shown()).toEqual({ name: "feat/person", source: "person", fixed: false });
    expect((await db.idea.findUniqueOrThrow({ where: { uuid } })).title).toBe("Bulk export");
  });

  it("refuses a name that is not safe or not valid for git", async () => {
    for (const name of BAD) await expect(rename(name), name).rejects.toMatchObject({ status: 422 });
    expect(await shown()).toMatchObject({ source: "suggested" });
  });

  it("keeps a name that was given while the option is off for later", async () => {
    await edit({ useFeatureBranch: false, featureBranchName: "feat/later" });
    expect(await shown()).toBeNull();
    await edit({ useFeatureBranch: true });
    expect(await shown()).toMatchObject({ name: "feat/later", source: "person" });
  });

  describe("fixing the name", () => {
    const quick = async () => { await begin(await task()); };
    const ofProposal = async () => {
      const proposal = await db.proposal.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "P", inputType: "idea", inputUuids: [uuid], status: "approved", createdByUuid: w.person.actorUuid,
      } });
      await begin(await task({ ideaUuid: null, proposalUuid: proposal.uuid }));
    };
    const STARTED = "Work on this idea has started";
    const starts = [
      ["a quick task starts", quick, STARTED], ["a task of the proposal starts", ofProposal, STARTED],
      ["a branch with its name is recorded", async () => { await record((await shown()).name); }, "A branch was recorded for this idea"],
    ] as const;

    it.each(starts)("the suggestion no longer follows the title once %s", async (_name, startWork) => {
      const { updatedAt } = await db.idea.findUniqueOrThrow({ where: { uuid } });
      await startWork();
      expect((await db.idea.findUniqueOrThrow({ where: { uuid } })).updatedAt).toEqual(updatedAt);
      await edit({ title: "Another title" });
      expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: true });
    });

    it.each(starts)("nobody can change a given name once %s, and the refusal says why", async (_name, startWork, why) => {
      await rename("feat/agent", agent);
      await startWork();
      for (const auth of [w.person, agent]) {
        for (const name of ["feat/other", null]) await expect(rename(name, auth)).rejects.toMatchObject({ ...FIXED, message: `${why}, so its branch name can't be changed` });
        await rename("feat/agent", auth);
      }
      expect(await shown()).toEqual({ name: "feat/agent", source: "agent", fixed: true });
    });

    it("doesn't happen for a design task", async () => {
      await begin(await task({ isDesign: true }));
      await rename("feat/other");
      expect(await shown()).toMatchObject({ name: "feat/other", fixed: false });
    });

    it("stays when the record is removed, and leaves the choice open", async () => {
      const { uuid: branchUuid } = await record(suggested);
      await removeBranchRecord(w.person, uuid, branchUuid);
      await expect(rename("feat/other")).rejects.toMatchObject(FIXED);
      await edit({ useFeatureBranch: false });
      expect(await shown()).toBeNull();
    });

    it("doesn't happen for a record of another branch, also from before the option was on", async () => {
      await edit({ useFeatureBranch: false });
      await record("feat/mine");
      await edit({ useFeatureBranch: true, title: "Another title" });
      const { uuid: branchUuid } = await record("feat/mine", { pullRequestUrl: PR(1), status: "open" });
      await updateBranchRecord(w.person, uuid, branchUuid, { branch: `${suggested}-2` });
      expect(await shown()).toEqual({ name: `idea/${uuid.slice(0, 8)}-another-title`, source: "suggested", fixed: false });
      await rename("feat/other", agent);
      expect(await shown()).toEqual({ name: "feat/other", source: "agent", fixed: false });
    });

    it("happens when a record of another branch is corrected to the name", async () => {
      const { uuid: branchUuid } = await record("feat/typo");
      await updateBranchRecord(w.person, uuid, branchUuid, { branch: suggested });
      expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: true });
    });

    it("happens when a pull request is recorded again with the name", async () => {
      await record("feat/typo", { pullRequestUrl: PR(1), status: "open" });
      await rename("feat/named");
      await record("feat/named", { pullRequestUrl: PR(1), status: "open" });
      expect(await shown()).toEqual({ name: "feat/named", source: "person", fixed: true });
    });

    it("a branch that was recorded before the name was changed to it fixes the name when it is recorded again, and updates open pages", async () => {
      await record();
      await rename("feat/a");
      expect(await shown()).toMatchObject({ name: "feat/a", fixed: false });
      const pagesOf = async (call: () => Promise<unknown>) => {
        vi.mocked(eventBus.emitChange).mockClear();
        await call();
        return vi.mocked(eventBus.emitChange).mock.calls.map(([event]) => `${event.entityType}:${event.entityUuid}`);
      };
      expect(await pagesOf(() => record())).toEqual([`idea:${uuid}`]);
      expect(await shown()).toEqual({ name: "feat/a", source: "person", fixed: true });
      expect(await pagesOf(() => record())).toEqual([]);
    });

    describe.runIf(overlaps)("at the same moment as a change", () => {
      /** Queues both calls on the idea's row, in this order. */
      const together = async (calls: (() => Promise<unknown>)[]) => {
        const started: Promise<unknown>[] = [];
        let settled: Promise<PromiseSettledResult<unknown>[]> | undefined;
        await db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 AS locked FROM "Idea" WHERE "uuid" = ${uuid} FOR UPDATE`;
          for (const call of calls) {
            started.push(call());
            settled = Promise.allSettled(started);
            await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(started.length), { timeout: 5_000, interval: 10 });
          }
        }, { timeout: 15_000 });
        return settled!;
      };
      const works = [
        ["a start", async () => { const taskUuid = await task(); return () => begin(taskUuid); }],
        ["a record of the name in use", async (name: string) => () => record(name)],
      ] as const;

      it.each(works)("%s that comes first refuses the change", async (_name, prepare) => {
        const [first, change] = await together([await prepare(suggested), () => rename("feat/other")]);
        expect(first.status).toBe("fulfilled");
        expect(change).toMatchObject({ status: "rejected", reason: FIXED });
        expect(await shown()).toEqual({ name: suggested, source: "suggested", fixed: true });
      });

      it.each(works)("%s that comes second keeps the changed name", async (_name, prepare) => {
        const results = await together([() => rename("feat/other"), await prepare("feat/other")]);
        expect(results.map(({ status }) => status)).toEqual(["fulfilled", "fulfilled"]);
        expect(await shown()).toEqual({ name: "feat/other", source: "person", fixed: true });
      });

      it("an agent never replaces a person's name that was saved first", async () => {
        const [, change] = await together([() => rename("feat/person"), () => rename("feat/agent", agent)]);
        expect(change).toMatchObject({ status: "rejected", reason: PERSONS_NAME });
        expect(await shown()).toMatchObject({ name: "feat/person", source: "person" });
      });
    });
  });

  it("REST, the page and the tool change the name and say why they refuse", async () => {
    const patch = (featureBranchName: unknown) => callRoute(patchIdeaRoute, { uuid }, { featureBranchName }, "PATCH");
    const save = (featureBranchName: unknown) => updateIdeaAction({ ideaUuid: uuid, projectUuid: w.projectUuid, featureBranchName: featureBranchName as string });
    const { call } = tools();
    const tool = (input: object) => call("chorus_edit_idea", { ideaUuid: uuid, ...input });

    expect(JSON.stringify(await patch(1))).toContain("must be a string or null");
    expect(await patch("a b")).toMatchObject({ status: 422, body: { error: { message: expect.stringContaining("only letters") } } });
    expect(await patch("feat/rest")).toMatchObject({ status: 200 });
    expect(await shown()).toMatchObject({ name: "feat/rest", source: "person" });
    expect(await save(1)).toEqual({ success: false, error: "Invalid arguments" });
    expect(await save("a b")).toEqual({ success: false, error: "featureBranchName: A branch name may contain only letters, digits, . _ - and /" });
    expect(await save("a..b")).toEqual({ success: false, error: expect.stringContaining("not a valid git branch name") });
    // A branch that people share, and a task's temporary branch: refused for a person and for an agent, in every way in.
    const reserved = "featureBranchName: main, master, trunk, develop, idea, release/… and chorus-task/… can't be an idea's branch";
    expect(await save("main")).toEqual({ success: false, error: reserved });
    expect(await patch("Release/1.2")).toMatchObject({ status: 422, body: { error: { message: reserved } } });
    expect(await tool({ featureBranchName: `chorus-task/${uuid}` })).toMatchObject({ isError: true, text: expect.stringContaining(reserved) });
    expect(await shown()).toMatchObject({ name: "feat/rest", source: "person" });
    expect(await save(null)).toMatchObject({ success: true });
    expect(await tool({ featureBranchName: "feat/tool" })).toMatchObject({ isError: false });
    expect(await shown()).toMatchObject({ name: "feat/tool", source: "agent" });

    // Refused before the parent is saved.
    const parentUuid = await idea({ isContainer: true });
    const parent = async () => (await db.idea.findUniqueOrThrow({ where: { uuid } })).parentUuid;
    expect(await tool({ parentUuid, featureBranchName: "a b" })).toMatchObject({ isError: true, text: expect.stringContaining("only letters") });
    await begin(await task());
    expect(await tool({ parentUuid, featureBranchName: "feat/x" })).toMatchObject({ isError: true, text: expect.stringContaining("has started") });
    expect(await parent()).toBeNull();
    expect(await patch("feat/x")).toMatchObject({ status: 409, body: { error: FIXED.details && { details: FIXED.details } } });
    expect(await save("feat/x")).toEqual({ success: false, error: "Work on this idea has started, so its branch name can't be changed", reason: "featureBranchNameFixed" });
  });

  describe("the branch that a task's work goes to", () => {
    const next = async (taskUuid: string) => (await listTaskRepositories(w.companyUuid, taskUuid)).ideaBranch;

    it("shows on a task without a record, and not on one with a record", async () => {
      const taskUuid = await task();
      expect(await callRoute(getTaskBranchesRoute, { uuid: taskUuid }, undefined, "GET"))
        .toMatchObject({ status: 200, body: { data: { ideaUuid: null, ideaBranch: suggested, repositories: [] } } });
      const other = await task();
      await rename("feat/one");
      await record("feat/one", {}, { taskUuid });
      expect(await next(taskUuid)).toBeNull();
      expect(await next(other)).toBe("feat/one");
    });

    it("doesn't show without the option, without an idea, for a design task, or for an idea in another project", async () => {
      const taskUuid = await task();
      expect(await next(await task({ ideaUuid: null }))).toBeNull();
      expect(await next(await task({ isDesign: true }))).toBeNull();
      await edit({ useFeatureBranch: false });
      expect(await next(taskUuid)).toBeNull();
      await edit({ useFeatureBranch: true });
      expect(await next(taskUuid)).toBe(suggested);
      await db.idea.update({ where: { uuid }, data: { projectUuid: await w.newProject("other") } });
      expect(await next(taskUuid)).toBeNull();
    });

    it.each(["done", "closed"])("doesn't show on a task that is %s", async (status) => {
      expect(await next(await task({ status: "to_verify" }))).toBe(suggested);
      expect(await next(await task({ status }))).toBeNull();
    });

    it("agrees with `delivery`: it shows until the idea's pull request is merged in every repository", async () => {
      const taskUuid = await task();
      const targets = async () => {
        const delivery = await getTaskDelivery(w.companyUuid, taskUuid);
        return delivery.mode === "idea_branch" ? delivery.repositories.map(({ repository, target }) => `${repository}: ${target}`) : delivery.mode;
      };
      const api = { repository: "acme/api" };
      // No repository yet.
      expect(await targets()).toEqual([]);
      expect(await next(taskUuid)).toBe(suggested);
      // One repository merged, the other without a pull request.
      await record(suggested, { pullRequestUrl: PR(1), status: "merged" });
      await record(suggested, api);
      expect(await targets()).toEqual(["acme/web: own_pr", "acme/api: idea_branch"]);
      expect(await next(taskUuid)).toBe(suggested);
      // One repository merged, the other open.
      await record(suggested, { ...api, pullRequestUrl: "https://github.com/acme/api/pull/1", status: "open" });
      expect(await targets()).toEqual(["acme/web: own_pr", "acme/api: idea_branch"]);
      expect(await next(taskUuid)).toBe(suggested);
      // Every repository merged: the work gets a pull request of its own.
      await record(suggested, { ...api, status: "merged" });
      expect(await targets()).toEqual(["acme/web: own_pr", "acme/api: own_pr"]);
      expect(await next(taskUuid)).toBeNull();
      // A new pull request on the idea's branch brings it back.
      await record(suggested, { pullRequestUrl: PR(2), status: "draft" });
      expect(await targets()).toEqual(["acme/web: idea_branch", "acme/api: own_pr"]);
      expect(await next(taskUuid)).toBe(suggested);
    });

    it("counts only pull requests on the idea's branch, and a closed one does not end the work there", async () => {
      const taskUuid = await task();
      await record("feat/a", { pullRequestUrl: PR(1), status: "merged" });
      expect(await next(taskUuid)).toBe(suggested);
      await record(suggested, { pullRequestUrl: PR(2), status: "closed" });
      expect(await next(taskUuid)).toBe(suggested);
      await record(suggested, { pullRequestUrl: PR(3), status: "merged" });
      expect(await next(taskUuid)).toBeNull();
    });

    it("shows none for a design task, as `delivery` does, and for a finished task when `delivery` names the branch", async () => {
      const design = await task({ isDesign: true });
      expect(await getTaskDelivery(w.companyUuid, design)).toEqual({ mode: "own_pr" });
      expect(await next(design)).toBeNull();
      for (const over of [{ status: "done" }, { status: "closed" }]) {
        const taskUuid = await task(over);
        expect(await getTaskDelivery(w.companyUuid, taskUuid)).toMatchObject({ mode: "idea_branch", branch: suggested });
        expect(await next(taskUuid)).toBeNull();
      }
    });
  });
});

describe("migration", () => {
  it("fixes a name without the title for ideas that have started, and leaves the others open", async () => {
    const database = new PGlite();
    try {
      const migrations = await migrationSql();
      const own = migrations.findIndex(({ name }) => name.endsWith("_idea_feature_branch_name"));
      await database.exec(migrations.slice(0, own).map(({ sql }) => sql).join("\n"));
      for (const [uuid, atStart] of [["11111111-on", true], ["22222222-off", false], ["33333333-open", null]]) {
        await database.query(`INSERT INTO "Idea" ("uuid", "companyUuid", "projectUuid", "title", "createdByUuid", "updatedAt", "featureBranchAtStart") VALUES ($1, 'c', 'p', 'T', 'u', now(), $2)`, [uuid, atStart]);
      }
      await database.exec(migrations.slice(own).map(({ sql }) => sql).join("\n"));
      const { rows } = await database.query(`SELECT "featureBranchName" AS name, "featureBranchNameSetByType" AS by, "featureBranchNameFixed" AS fixed FROM "Idea" ORDER BY "uuid"`);
      expect(rows).toEqual([
        { name: "idea/11111111", by: null, fixed: true }, { name: "idea/22222222", by: null, fixed: true }, { name: null, by: null, fixed: false },
      ]);
    } finally {
      await database.close();
    }
  }, 60_000);
});
