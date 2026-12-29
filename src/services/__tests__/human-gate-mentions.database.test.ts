import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { approveProposalFromPending, reopenTaskFromPending, verifyTaskFromPending } from "@/app/(dashboard)/pending/actions";
import { updateTaskStatusAction } from "@/app/(dashboard)/projects/[uuid]/tasks/[taskUuid]/actions";
import { revokeProposalAction } from "@/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/actions";
import type { AuthContext } from "@/types/auth";
import { QUESTION_ANSWER_RECORDED } from "@/types/question-round";
import * as activityService from "../activity.service";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { answerRequest, createRequest } from "../approval-request.service";
import { createComment } from "../comment.service";
import { countLockWaits, isOperation, pauseAtQuery, startDatabase, startPostgresDatabase } from "../design-plugins/__tests__/design-database-kit";
import { answerElaboration, startElaboration, verifyElaboration } from "../elaboration.service";
import { InboundQueue } from "../external-comms/inbound";
import type { ExternalChannelProvider } from "../external-comms/provider";
import { registerProviderModule } from "../external-comms/registry";
import { createInboundRouter } from "../external-comms/routing";
import { DEFAULT_WATCHDOG } from "../external-comms/settings";
import { getHumanGates, type HumanGate } from "../human-gates.service";
import { updateIdea } from "../idea.service";
import { rejectProposal } from "../proposal.service";
import { answerRound, applyAnswers, findRoundWithQuestions, openRound, resolveRound } from "../question-round.service";
import { updateTask } from "../task.service";

const state = vi.hoisted(() => ({ db: null as unknown, auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: state.auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), on: vi.fn(), off: vi.fn() },
  controlEventName: (uuid: string) => `control:${uuid}`,
  transcriptEventName: (uuid: string) => `transcript:${uuid}`,
}));

const options = [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }];
const questions = [{ id: "q1", text: "Proceed?", category: "scope" as const, options }];
const answers = [{ questionId: "q1", selectedOptionId: "yes", customText: null }];

type ItemType = HumanGate["item"]["type"];

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const app = `human-gate-mentions-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "gate_mentions", app), overlaps: true }] : []),
];

describe.each(backends)("human gate mentions with real reactions on $name", ({ name, start, overlaps }) => {
  let stopDatabase: (() => Promise<void>) | undefined;
  let db: PrismaClient;
  let companyUuid: string;
  let projectUuid: string;
  let agentUuid: string;
  let personUuid: string;
  let otherPersonUuid: string;
  let auth: AuthContext;
  let targets: Record<ItemType, string>;
  let messengerTarget: "task" | "idea";

  const providerId = `test-messenger-${name.toLowerCase()}`;
  const queue = new InboundQueue(providerId);
  const plain = (text: string) => text;
  const provider: ExternalChannelProvider = {
    id: providerId,
    capabilities: { directMessageThreads: false, agentIdentity: false, sendReceipts: false, maxTextLength: 2000 },
    text: { body: plain, literal: plain, literalWithoutLinks: plain, bold: plain, italic: plain, quote: plain, link: plain, errorMark: "!" },
    idProblem: () => undefined,
    isDirectMessage: async () => true,
    messageTime: id => new Date(Number(id)),
    positionAt: date => String(+date),
    connect: async () => {},
    disconnect: async () => {},
    configure: () => {},
    send: async () => { throw new Error("Unexpected outbound message"); },
    read: async () => ({ messages: [] }),
    readInbound: async () => ({ messages: [] }),
    openDirectMessage: async () => "test-inbox",
    permalink: async () => "https://messenger.example.test/reply",
    subscribe: request => queue.subscribe(request),
    onInbound: () => () => {},
    health: () => ({ connected: true }),
  };

  beforeAll(async () => {
    const started = await start();
    db = started.db;
    stopDatabase = started.stop;
    state.db = db;
    registerProviderModule({
      id: providerId, displayName: "Test messenger", connectionName: "test inbox", declaration: { fields: [] },
      commonSettings: () => ({
        enabled: false, companyUuid, defaultDmEntity: messengerTarget + ":" + targets[messengerTarget],
        subscriptionWindowMs: 86_400_000, watchdog: DEFAULT_WATCHDOG,
      }),
      connectionKey: () => providerId,
      create: () => provider,
    });
  }, 60_000);

  afterAll(async () => {
    await stopDatabase?.();
  });

  beforeEach(async () => {
    messengerTarget = "task";
    companyUuid = (await db.company.create({ data: { name: "Mention reactions" } })).uuid;
    personUuid = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Reader" } })).uuid;
    otherPersonUuid = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Observer" } })).uuid;
    projectUuid = (await db.project.create({ data: { companyUuid, name: "Reactions", visibility: "public" } })).uuid;
    agentUuid = (await db.agent.create({ data: { companyUuid, ownerUuid: personUuid, name: "Author" } })).uuid;
    auth = { type: "user", companyUuid, actorUuid: personUuid };
    state.auth.mockResolvedValue(auth);
    const base = { companyUuid, projectUuid, createdByUuid: personUuid };
    const assigned = { assigneeType: "agent", assigneeUuid: agentUuid };
    targets = {
      idea: (await db.idea.create({ data: { ...base, ...assigned, title: "Idea", status: "elaborating" } })).uuid,
      task: (await db.task.create({ data: { ...base, ...assigned, title: "Task", status: "assigned" } })).uuid,
      proposal: (await db.proposal.create({ data: {
        ...base, title: "Proposal", inputType: "idea", inputUuids: [], createdByType: "user", status: "pending",
      } })).uuid,
      document: (await db.document.create({ data: { ...base, title: "Document", type: "prd" } })).uuid,
    };
  });

  function comment(targetType: ItemType, content: string, authorUuid = personUuid, authorType: "user" | "agent" = "user") {
    return createComment({ companyUuid, targetType, targetUuid: targets[targetType], content, authorType, authorUuid });
  }

  async function mention(targetType: ItemType, {
    recipient = personUuid, author = agentUuid, at = new Date(Date.now() - 1000), writeDelayMs = 0,
  } = {}) {
    const source = await comment(targetType, `@[Reader](user:${recipient}) Could you take a look?`, author, "agent");
    const where = { companyUuid, sourceUuid: source.uuid, mentionedUuid: recipient };
    await vi.waitFor(async () => expect(await db.mention.count({ where })).toBe(1));
    await db.comment.update({ where: { uuid: source.uuid }, data: { createdAt: at } });
    const [row] = await db.mention.updateManyAndReturn({ where, data: { createdAt: new Date(+at + writeDelayMs) } });
    return { ...row, createdAt: at };
  }

  async function mentionInTaskDescription(revision = 1) {
    await updateTask(targets.task, { description: `@[Reader](user:${personUuid}) Could you review?` }, {
      actorType: "agent", actorUuid: agentUuid,
    });
    const where = {
      companyUuid, sourceType: "task", sourceUuid: targets.task, mentionedUuid: personUuid, sourceDescriptionRevision: revision,
    };
    await vi.waitFor(async () => expect(await db.mention.count({ where })).toBe(1));
    return db.mention.findFirstOrThrow({ where });
  }

  async function gates(includeTask = true) {
    const task = await db.task.findUniqueOrThrow({ where: { uuid: targets.task } });
    return getHumanGates(companyUuid, agentUuid, includeTask ? [task] : [], { visibleProjects: new Set([projectUuid]) });
  }

  async function mentions(targetType: ItemType, includeTask = true) {
    const { byTask, waiting } = await gates(includeTask);
    const list = targetType === "task" && includeTask ? byTask.get(targets.task) ?? [] : waiting;
    return list.filter(gate => gate.kind === "mention" && gate.item.uuid === targets[targetType]);
  }

  function raiseApproval(addressee: string) {
    return createRequest({
      companyUuid, actor: { type: "agent", uuid: agentUuid }, targetType: "task", targetUuid: targets.task,
      question: "Proceed?", options, addressees: [{ type: "user", uuid: addressee }],
    });
  }

  function submittedTask() {
    return db.task.update({
      where: { uuid: targets.task },
      data: { status: "to_verify", createdByUuid: otherPersonUuid },
    });
  }

  function startIdeaRound() {
    return startElaboration({
      companyUuid, ideaUuid: targets.idea, actorUuid: agentUuid, actorType: "agent", depth: "minimal", questions,
    });
  }

  function answerIdeaRound(answerer = personUuid) {
    return answerElaboration({ companyUuid, ideaUuid: targets.idea, actorUuid: answerer, actorType: "user", answers });
  }

  it("groups several mentions by person and item, using the first unanswered mention", async () => {
    const first = await mention("task", { at: new Date(Date.now() - 5000) });
    const reaction = await comment("task", "I reviewed the first request.");
    const second = await mention("task", { at: new Date(+new Date(reaction.createdAt) + 1) });
    await mention("task", { at: new Date(+second.createdAt + 1) });

    const expected = [{
      uuid: second.uuid, kind: "mention", since: second.createdAt.toISOString(), holdsStart: false, questionCount: null,
      item: { type: "task", uuid: targets.task, projectUuid, title: "Task" },
      waitingFor: [{ type: "user", uuid: personUuid, name: "Reader" }],
    }];
    expect(second.uuid).not.toBe(first.uuid);
    expect(await mentions("task")).toEqual(expected);
    expect(await mentions("task", false)).toEqual(expected);
    expect((await gates()).waiting).toEqual([]);
  });

  it.each(["task", "idea"] as const)("settles a description mention on a %s when answered before delivery", async (sourceType) => {
    const sourceUuid = targets[sourceType];
    const content = `@[Reader](user:${personUuid}) Could you take a look?`;
    const actor = { actorType: "agent", actorUuid: agentUuid };
    const delivery = Promise.withResolvers<void>();
    const createMany = db.mention.createMany.bind(db.mention);
    const delayed = vi.spyOn(db.mention, "createMany").mockImplementationOnce(
      (async (args: Parameters<typeof createMany>[0]) => {
        await delivery.promise;
        return createMany(args);
      }) as typeof db.mention.createMany,
    );

    try {
      const saved = sourceType === "task"
        ? await updateTask(sourceUuid, { description: content }, actor)
        : await updateIdea(sourceUuid, companyUuid, { content }, actor);

      await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
      const sourceWrittenAt = new Date(saved.updatedAt);
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(+sourceWrittenAt));
      const reaction = await comment(sourceType, "Reviewed.");
      expect(+new Date(reaction.createdAt)).toBeGreaterThan(+sourceWrittenAt);

      const where = { companyUuid, sourceType, sourceUuid, mentionedUuid: personUuid };
      expect(await db.mention.count({ where })).toBe(0);
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(+new Date(reaction.createdAt)));
      delivery.resolve();

      await vi.waitFor(async () => expect(await db.mention.findFirst({ where }))
        .toMatchObject({ createdAt: sourceWrittenAt }));
      expect(await mentions(sourceType)).toEqual([]);
    } finally {
      delivery.resolve();
      delayed.mockRestore();
    }
  });

  it.skipIf(!overlaps).each(["task", "idea"] as const)(
    "keeps a mention on a %s open after a reply before the locked edit",
    async (sourceType) => {
      const sourceUuid = targets[sourceType];
      const content = `@[Reader](user:${personUuid}) Could you take a look?`;
      const actor = { actorType: "agent", actorUuid: agentUuid };
      const locked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const lock = db.$transaction(async tx => {
        if (sourceType === "task") {
          await tx.$queryRaw`SELECT "uuid" FROM "Task" WHERE "uuid" = ${sourceUuid} FOR UPDATE`;
        } else {
          await tx.$queryRaw`SELECT "uuid" FROM "Idea" WHERE "uuid" = ${sourceUuid} FOR UPDATE`;
        }
        locked.resolve();
        await release.promise;
      });
      await Promise.race([locked.promise, lock]);

      const write = sourceType === "task"
        ? updateTask(sourceUuid, { description: content }, actor)
        : updateIdea(sourceUuid, companyUuid, { content }, actor);
      let reactionTime: number;
      try {
        await vi.waitFor(async () => expect(await countLockWaits(db, app)).toBe(1));
        const reaction = await comment(sourceType, "Unrelated note before the edit.");
        const createdAt = +new Date(reaction.createdAt);
        await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(createdAt));
        reactionTime = createdAt;
      } finally {
        release.resolve();
        await lock;
      }

      const saved = await write;
      const where = { companyUuid, sourceType, sourceUuid, mentionedUuid: personUuid };
      await vi.waitFor(async () => expect(await db.mention.findFirst({ where }))
        .toMatchObject({ createdAt: new Date(saved.updatedAt) }));
      expect(+new Date(saved.updatedAt)).toBeGreaterThan(reactionTime);
      expect(await mentions(sourceType)).toHaveLength(1);
    },
  );

  it.skipIf(!overlaps).each(["task", "idea"] as const)(
    "keeps a mention on a %s open for a comment saved before the edit commits",
    async (sourceType) => {
      const sourceUuid = targets[sourceType];
      const content = `@[Reader](user:${personUuid}) Could you take a look?`;
      const actor = { actorType: "agent", actorUuid: agentUuid };
      const paused = pauseAtQuery(db, { after: isOperation(sourceType === "task" ? "Task" : "Idea", "update") });
      state.db = paused.client;
      const write = sourceType === "task"
        ? updateTask(sourceUuid, { description: content }, actor)
        : updateIdea(sourceUuid, companyUuid, { content }, actor);

      let before: Awaited<ReturnType<typeof comment>>;
      try {
        await Promise.race([paused.reached, write.then(() => { throw new Error("Edit completed before the pause"); })]);
        state.db = db;
        const visibleText = sourceType === "task"
          ? (await db.task.findUniqueOrThrow({ where: { uuid: sourceUuid } })).description
          : (await db.idea.findUniqueOrThrow({ where: { uuid: sourceUuid } })).content;
        expect(visibleText).not.toBe(content);
        const pausedAt = Date.now();
        await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(pausedAt));
        before = await comment(sourceType, "Written while the old text was visible.");
      } finally {
        state.db = db;
        paused.resume();
        await write;
      }

      const saved = await write;
      const where = { companyUuid, sourceType, sourceUuid, mentionedUuid: personUuid };
      await vi.waitFor(async () => expect(await db.mention.findFirst({ where }))
        .toMatchObject({ sourceDescriptionRevision: 1, createdAt: new Date(saved.updatedAt) }));
      expect(+new Date(before.createdAt)).toBeGreaterThan(+new Date(saved.updatedAt));
      expect(await db.comment.findUnique({ where: { uuid: before.uuid } })).toMatchObject({ visibleDescriptionRevision: 0 });
      expect(await mentions(sourceType)).toHaveLength(1);

      const after = await comment(sourceType, "Reviewed the edit.");
      // Wall-clock order need not distinguish the two writes if we observed the edit.
      await db.comment.update({ where: { uuid: after.uuid }, data: { createdAt: new Date(saved.updatedAt) } });
      expect(await db.comment.findUnique({ where: { uuid: after.uuid } })).toMatchObject({ visibleDescriptionRevision: 1 });
      expect(await mentions(sourceType)).toEqual([]);
    },
  );

  it.skipIf(!overlaps).each(["task", "idea"] as const)(
    "uses the revision visible at the %s comment insert",
    async (sourceType) => {
      const paused = pauseAtQuery(db, {
        before: call => call.sql.includes('INSERT INTO "Comment"') || isOperation("Comment", "create")(call),
      });
      state.db = paused.client;
      const reaction = comment(sourceType, "Reviewed.");
      try {
        await Promise.race([paused.reached, reaction.then(() => { throw new Error("Comment completed before the pause"); })]);
        state.db = db;
        const actor = { actorType: "agent", actorUuid: agentUuid };
        const content = `@[Reader](user:${personUuid}) Reviewed?`;
        if (sourceType === "task") await updateTask(targets.task, { description: content }, actor);
        else await updateIdea(targets.idea, companyUuid, { content }, actor);
        await vi.waitFor(async () => expect(await mentions(sourceType)).toHaveLength(1));
      } finally {
        state.db = db;
        paused.resume();
        await reaction;
      }
      const saved = await reaction;
      expect(await db.comment.findUnique({ where: { uuid: saved.uuid } })).toMatchObject({ visibleDescriptionRevision: 1 });
      expect(await mentions(sourceType)).toEqual([]);
    },
  );

  it.skipIf(!overlaps)("uses the revision visible when a question answer was saved", async () => {
    const target = { companyUuid, targetType: "task" as const, targetUuid: targets.task };
    const opener = { type: "agent", uuid: agentUuid };
    const answerer = { type: "user", uuid: personUuid };
    const round = await openRound({ ...target, actor: opener, questions });
    const paused = pauseAtQuery(db, { after: isOperation("Task", "update") });
    state.db = paused.client;
    const write = updateTask(targets.task, { description: `@[Reader](user:${personUuid}) Reviewed?` }, {
      actorType: "agent", actorUuid: agentUuid,
    });
    try {
      await Promise.race([paused.reached, write.then(() => { throw new Error("Edit completed before the pause"); })]);
      state.db = db;
      await answerRound({ ...target, roundUuid: round.uuid, actor: answerer, answers });
    } finally {
      state.db = db;
      paused.resume();
      await write;
    }

    const where = { companyUuid, targetUuid: targets.task, action: QUESTION_ANSWER_RECORDED };
    expect(await db.activity.findFirst({ where })).toMatchObject({ visibleDescriptionRevision: 0 });
    await vi.waitFor(async () => expect(await mentions("task")).toHaveLength(1));

    await resolveRound({ companyUuid, roundUuid: round.uuid, actor: opener });
    const nextRound = await openRound({ ...target, actor: opener, questions });
    await answerRound({ ...target, roundUuid: nextRound.uuid, actor: answerer, answers });
    expect(await db.activity.findFirst({ where, orderBy: { id: "desc" } })).toMatchObject({ visibleDescriptionRevision: 1 });
    expect(await mentions("task")).toEqual([]);
  });

  it.skipIf(!overlaps)("captures the revision at the question answer write", async () => {
    const target = { companyUuid, targetType: "task" as const, targetUuid: targets.task };
    const round = await openRound({ ...target, actor: { type: "agent", uuid: agentUuid }, questions });
    const paused = pauseAtQuery(db, { before: isOperation("Question", "update") });
    state.db = paused.client;
    const write = answerRound({ ...target, roundUuid: round.uuid, actor: { type: "user", uuid: personUuid }, answers });
    try {
      await Promise.race([paused.reached, write.then(() => { throw new Error("Expected a paused answer write"); })]);
      state.db = db;
      await mentionInTaskDescription();
    } finally {
      state.db = db;
      paused.resume();
      await write;
    }
    expect(await mentions("task")).toEqual([]);
  });

  it("orders unread description mentions by revision when edit clocks disagree", async () => {
    const first = await mentionInTaskDescription();
    await updateTask(targets.task, { description: null }, { actorType: "agent", actorUuid: agentUuid });
    const second = await mentionInTaskDescription(2);
    await db.mention.update({
      where: { uuid: second.uuid }, data: { createdAt: new Date(first.createdAt.getTime() - 1000) },
    });
    expect(await mentions("task")).toMatchObject([{ uuid: first.uuid }]);

    const earlierComment = await mention("task", { at: new Date(first.createdAt.getTime() - 500) });
    expect(await mentions("task")).toMatchObject([{ uuid: earlierComment.uuid }]);
  });

  it("ignores reactions from another person or on a different item and settles an exact match", async () => {
    const open = await mention("task");
    await comment("task", "I've looked at it.", otherPersonUuid);
    await comment("document", "I've looked at it.");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);

    await comment("task", "Reviewed.");
    expect(await mentions("task")).toEqual([]);
  });

  it("ignores another agent's mention", async () => {
    const other = await db.agent.create({ data: { companyUuid, name: "Other agent" } });
    await mention("task", { author: other.uuid });
    expect(await mentions("task")).toEqual([]);
    expect(await mentions("task", false)).toEqual([]);
  });

  it("keeps an unanswered mention when its recipient has been deleted", async () => {
    const open = await mention("task", { recipient: otherPersonUuid });
    await db.user.update({ where: { uuid: otherPersonUuid }, data: { deletedAt: new Date() } });
    expect(await mentions("task")).toMatchObject([{
      uuid: open.uuid,
      waitingFor: [{ type: "user", uuid: personUuid }],
    }]);

    await comment("task", "This is the agent owner responding.");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    await raiseApproval(personUuid);
    expect(await mentions("task")).toEqual([]);

    await db.agent.update({ where: { uuid: agentUuid }, data: { ownerUuid: null } });
    expect(await mentions("task", false)).toMatchObject([{ uuid: open.uuid, waitingFor: [] }]);
  });

  it("suppresses only the person also named by an approval gate, both on the task and in waiting", async () => {
    await mention("task");
    const observer = await mention("task", { recipient: otherPersonUuid });
    const { request } = await raiseApproval(personUuid);
    for (const includeTask of [true, false]) {
      const { byTask, waiting } = await gates(includeTask);
      const list = includeTask ? byTask.get(targets.task) : waiting;
      expect(list?.map(gate => [gate.kind, gate.uuid])).toEqual(expect.arrayContaining([
        ["approval_request", request.uuid], ["mention", observer.uuid],
      ]));
      expect(list).toHaveLength(2);
    }
  });

  it("settles a description mention through an approval answer", async () => {
    const open = await mentionInTaskDescription();
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    const { request } = await raiseApproval(personUuid);
    await answerRequest({ auth, requestUuid: request.uuid, optionId: "yes" });
    expect(await mentions("task")).toEqual([]);
    expect((await gates()).byTask.get(targets.task) ?? []).toEqual([]);
  });

  it("settles a mention through a question answer", async () => {
    const open = await mention("task");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    const round = await openRound({
      companyUuid, targetType: "task", targetUuid: targets.task, actor: { type: "agent", uuid: agentUuid }, questions,
    });
    await answerRound({
      companyUuid, targetType: "task", targetUuid: targets.task, roundUuid: round.uuid,
      actor: { type: "user", uuid: personUuid }, answers,
    });
    expect(await mentions("task")).toEqual([]);
  });

  it("keeps a mention settled after another person replaces the partial answer", async () => {
    const open = await mention("task");
    const target = { companyUuid, targetType: "task" as const, targetUuid: targets.task };
    const round = await openRound({
      ...target, actor: { type: "agent", uuid: agentUuid },
      questions: [...questions, { ...questions[0], id: "q2", text: "Also proceed with the second part?" }],
      addressees: [{ type: "user", uuid: otherPersonUuid }],
    });
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    const partial = await answerRound({ ...target, roundUuid: round.uuid, actor: { type: "user", uuid: personUuid }, answers });
    expect(partial.round.status).toBe("pending_answers");
    expect(await mentions("task")).toEqual([]);
    const replacement = await answerRound({
      ...target, roundUuid: round.uuid, actor: { type: "user", uuid: otherPersonUuid }, answers,
    });
    expect(replacement.round.status).toBe("pending_answers");
    expect(await mentions("task")).toEqual([]);
    await answerRound({
      ...target, roundUuid: round.uuid, actor: { type: "user", uuid: otherPersonUuid },
      answers: [{ ...answers[0], questionId: "q2" }],
    });
    expect(await mentions("task")).toEqual([]);
  });

  it.each(["task", "idea"] as const)("keeps a %s mention posted after the answer write but before its summary", async (targetType) => {
    const target = { companyUuid, targetType, targetUuid: targets[targetType] };
    const opener = { type: "agent", uuid: agentUuid };
    const round = await openRound({ ...target, actor: opener, questions });
    const createActivity = activityService.createActivity;
    const delayedSummary = vi.spyOn(activityService, "createActivity").mockImplementation(async (activity) => {
      if (activity.action === "questions_answered" || activity.action === "elaboration_answered") {
        const evidence = await db.activity.findFirstOrThrow({
          where: { companyUuid, action: QUESTION_ANSWER_RECORDED, actorUuid: personUuid },
        });
        expect(evidence.projectUuid).toBe(projectUuid);
        await mention(targetType, { at: new Date(+evidence.createdAt + 1) });
      }
      return createActivity(activity);
    });
    try {
      await answerRound({
        ...target, roundUuid: round.uuid, actor: { type: "user", uuid: personUuid }, answers,
      });
    } finally {
      delayedSummary.mockRestore();
    }
    expect(await mentions(targetType)).toHaveLength(1);
  });

  it("rejects a human answer using the previous project after a task moves", async () => {
    const round = await openRound({
      companyUuid, targetType: "task", targetUuid: targets.task,
      actor: { type: "agent", uuid: agentUuid }, questions,
    });
    const stored = (await findRoundWithQuestions(round.uuid))!;
    const destination = await db.project.create({ data: { companyUuid, name: "Destination" } });
    await db.task.update({ where: { uuid: targets.task }, data: { projectUuid: destination.uuid } });

    await expect(applyAnswers(stored, answers, { type: "user", uuid: personUuid }, ["pending_answers"], projectUuid))
      .rejects.toMatchObject({ code: "ROUND_NOT_FOUND" });
    expect(await db.activity.count({ where: { companyUuid, action: QUESTION_ANSWER_RECORDED } })).toBe(0);
    expect((await findRoundWithQuestions(round.uuid))?.questions[0].answeredAt).toBeNull();
  });

  it("settles a mention through an elaboration answer", async () => {
    const open = await mention("idea");
    expect(await mentions("idea")).toMatchObject([{ uuid: open.uuid }]);
    await startIdeaRound();
    await answerIdeaRound();
    expect(await mentions("idea")).toEqual([]);
  });

  it("settles a mention through elaboration verification by the mentioned person", async () => {
    await startIdeaRound();
    await answerIdeaRound(otherPersonUuid);
    const open = await mention("idea");
    expect(await mentions("idea")).toMatchObject([{ uuid: open.uuid }]);
    await verifyElaboration({ companyUuid, ideaUuid: targets.idea, actorUuid: personUuid, actorType: "user" });
    expect(await mentions("idea")).toEqual([]);
  });

  it("settles a mention through proposal rejection", async () => {
    const open = await mention("proposal");
    expect(await mentions("proposal")).toMatchObject([{ uuid: open.uuid }]);
    await rejectProposal(targets.proposal, personUuid, "Please revise.", auth);
    expect(await mentions("proposal")).toEqual([]);
  });

  it("keeps the mention settled after the proposal approval is revoked", async () => {
    const open = await mention("proposal");
    expect(await mentions("proposal")).toMatchObject([{ uuid: open.uuid }]);
    const version = (await db.proposal.findUniqueOrThrow({ where: { uuid: targets.proposal } })).updatedAt.toISOString();
    expect(await approveProposalFromPending(targets.proposal, version)).toMatchObject({ success: true });
    expect(await mentions("proposal")).toEqual([]);
    expect(await revokeProposalAction(targets.proposal)).toEqual({ success: true });
    expect(await mentions("proposal")).toEqual([]);
  });

  it("settles a description mention when the person sends the task back from Pending", async () => {
    const open = await mentionInTaskDescription();
    const task = await submittedTask();
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    expect(await reopenTaskFromPending(task.uuid, task.updatedAt.toISOString())).toMatchObject({ success: true });
    expect(await mentions("task")).toEqual([]);
  });

  it("settles a mention on a Pending send-back when the former assignee is gone", async () => {
    const task = await submittedTask();
    const orphaned = await db.task.update({
      where: { uuid: task.uuid },
      data: { assigneeUuid: randomUUID() },
    });
    const open = await mention("task");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    expect(await reopenTaskFromPending(task.uuid, orphaned.updatedAt.toISOString()))
      .toMatchObject({ success: true, needsAssignee: true });
    expect(await db.task.findUniqueOrThrow({ where: { uuid: task.uuid } })).toMatchObject({ status: "open" });
    const transition = await db.activity.findFirstOrThrow({
      where: {
        companyUuid, targetType: "task", targetUuid: task.uuid, action: "execution_started",
        value: { path: ["sentBackFromPending"], equals: true },
      },
    });
    expect(transition.value).toMatchObject({ from: "to_verify", to: "open" });
    expect(await mentions("task")).toEqual([]);

    const later = await mention("task", { at: new Date(+transition.createdAt + 1) });
    expect(await mentions("task")).toMatchObject([{ uuid: later.uuid }]);
  });

  it("drops mentions on a task finished through verification even when another person verifies", async () => {
    const task = await submittedTask();
    const open = await mention("task");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    state.auth.mockResolvedValue({ ...auth, actorUuid: otherPersonUuid });
    expect(await verifyTaskFromPending(task.uuid, task.updatedAt.toISOString())).toMatchObject({ success: true });
    expect(await mentions("task")).toEqual([]);
  });

  it("keeps an unanswered mention when the person starts the task", async () => {
    const open = await mention("task");
    expect(await updateTaskStatusAction(targets.task, "in_progress")).toMatchObject({ success: true });
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
  });

  it("keeps a mention open after an ordinary status change from submitted work", async () => {
    const task = await submittedTask();
    const open = await mention("task");
    expect(await updateTaskStatusAction(task.uuid, "in_progress")).toMatchObject({ success: true });
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
  });

  it("keeps a mention settled when a task verified by the person returns to To Do", async () => {
    const task = await submittedTask();
    const open = await mention("task");
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    expect(await verifyTaskFromPending(task.uuid, task.updatedAt.toISOString())).toMatchObject({ success: true });
    await updateTask(task.uuid, { status: "open" }, { actorType: "user", actorUuid: otherPersonUuid },
      "done", { moveToTodo: true });
    expect(await mentions("task")).toEqual([]);
  });

  it("keeps a mention on a document when its linked proposal is finished", async () => {
    await db.document.update({ where: { uuid: targets.document }, data: { proposalUuid: targets.proposal } });
    await db.proposal.update({ where: { uuid: targets.proposal }, data: { status: "approved" } });
    const open = await mention("document");
    expect(await mentions("document")).toMatchObject([{ uuid: open.uuid }]);
  });

  async function deliverMessengerReply(externalUser: string, originalAt: Date, deliveredLater: boolean, targetType: "task" | "idea" = "task", originalAtMicros?: string) {
    messengerTarget = targetType;
    const channel = randomUUID();
    await queue.persist({
      channel, ts: String(+originalAt), originalAt, ...(originalAtMicros && { originalAtMicros }), user: externalUser, directMessage: true, text: "Reviewed.", raw: {},
    }, deliveredLater);
    const route = createInboundRouter(provider, 86_400_000);
    let routingError: unknown;
    await queue.drain(async (event, tx) => {
      try {
        return await route(event, tx);
      } catch (error) {
        routingError = error;
        throw error;
      }
    }, [], () => true);
    if (routingError) throw routingError;

    expect(await db.externalInboundEvent.findFirstOrThrow({ where: { provider: providerId, channel } })).toMatchObject({
      status: "delivered", commentUuids: [expect.any(String)],
    });
  }

  it.skipIf(!overlaps)("uses the messenger send time against confirmed visibility", async () => {
    const externalUser = "sender";
    await db.externalUserIdentity.create({ data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser } });
    await db.task.update({ where: { uuid: targets.task }, data: { assigneeType: null, assigneeUuid: null } });
    const paused = pauseAtQuery(db, { after: isOperation("Task", "update") });
    state.db = paused.client;
    const write = updateTask(targets.task, { description: `@[Reader](user:${personUuid}) Reviewed?` }, {
      actorType: "agent", actorUuid: agentUuid,
    });
    let sentBeforeCommit: Date;
    try {
      await Promise.race([paused.reached, write.then(() => { throw new Error("Edit completed before the pause"); })]);
      const pausedAt = Date.now();
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(pausedAt));
      sentBeforeCommit = new Date();
    } finally {
      state.db = db;
      paused.resume();
      await write;
    }
    const where = { companyUuid, sourceType: "task", sourceUuid: targets.task };
    await vi.waitFor(async () => expect(await db.mention.count({ where })).toBe(1));
    const open = await db.mention.findFirstOrThrow({ where });
    expect(+sentBeforeCommit).toBeGreaterThan(+open.createdAt);
    await deliverMessengerReply(externalUser, sentBeforeCommit, true);
    expect(await mentions("task")).toHaveLength(1);

    const visibleAt = Number(open.sourceVisibleMicros! / BigInt(1_000));
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(visibleAt));
    await deliverMessengerReply(externalUser, new Date(), false);
    expect(await mentions("task")).toEqual([]);
  });

  it.skipIf(!overlaps).each(["task", "idea"] as const)(
    "keeps a linked reply pending after the %s commit but before acknowledgment",
    async (sourceType) => {
      const externalUser = "sender";
      await db.externalUserIdentity.create({ data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser } });
      const committed = Promise.withResolvers<void>();
      const acknowledge = Promise.withResolvers<void>();
      state.db = new Proxy(db, {
        get(client, key, receiver) {
          if (key !== "$transaction") return Reflect.get(client, key, receiver);
          return async (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
            const result = await client.$transaction(run);
            committed.resolve();
            await acknowledge.promise;
            return result;
          };
        },
      });
      const actor = { actorType: "agent", actorUuid: agentUuid };
      const content = `@[Reader](user:${personUuid}) Reviewed?`;
      const write = sourceType === "task"
        ? updateTask(targets.task, { description: content }, actor)
        : updateIdea(targets.idea, companyUuid, { content }, actor);
      let sentAt: Date;
      try {
        await Promise.race([committed.promise, write.then(() => { throw new Error("Expected a paused acknowledgment"); })]);
        state.db = db;
        const [clock] = await db.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS at FROM (SELECT pg_sleep(0.01)) AS elapsed`;
        sentAt = clock.at;
        await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(+sentAt));
      } finally {
        state.db = db;
        acknowledge.resolve();
        await write;
      }
      const where = { companyUuid, sourceType, sourceUuid: targets[sourceType] };
      await vi.waitFor(async () => expect(await db.mention.count({ where })).toBe(1));
      await deliverMessengerReply(externalUser, sentAt, true, sourceType);
      const open = await db.mention.findFirstOrThrow({ where });
      expect(await mentions(sourceType)).toMatchObject([{ uuid: open.uuid }]);

      const visibleAt = Number(open.sourceVisibleMicros! / BigInt(1_000));
      await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(visibleAt));
      await deliverMessengerReply(externalUser, new Date(), false, sourceType);
      expect(await mentions(sourceType)).toEqual([]);
    },
  );

  it("orders linked replies within the same millisecond as confirmed visibility", async () => {
    const externalUser = "sender";
    await db.externalUserIdentity.create({ data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser } });
    await db.task.update({ where: { uuid: targets.task }, data: { assigneeType: null, assigneeUuid: null } });
    const open = await mentionInTaskDescription();
    expect(open.sourceVisibleMicros).toEqual(expect.any(BigInt));
    const millis = open.sourceVisibleMicros! / BigInt(1_000);
    const at = new Date(Number(millis));
    const micros = millis * BigInt(1_000);
    // A fixed fractional cutoff makes both directions deterministic within one millisecond.
    await db.mention.update({ where: { uuid: open.uuid }, data: { sourceVisibleMicros: micros + BigInt(500) } });
    await deliverMessengerReply(externalUser, at, true, "task", String(micros + BigInt(100)));
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
    await deliverMessengerReply(externalUser, at, true, "task", String(micros + BigInt(900)));
    expect(await mentions("task")).toEqual([]);
  });

  it("keeps a linked reply pending when visibility could not be confirmed", async () => {
    const externalUser = "sender";
    await db.externalUserIdentity.create({ data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser } });
    await db.task.update({ where: { uuid: targets.task }, data: { assigneeType: null, assigneeUuid: null } });
    const open = await mentionInTaskDescription();
    await db.mention.update({ where: { uuid: open.uuid }, data: { sourceVisibleMicros: null } });
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(+open.createdAt));
    await deliverMessengerReply(externalUser, new Date(), false);
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);

    await comment("task", "Reviewed.");
    expect(await mentions("task")).toEqual([]);
  });

  it.each([
    ["linked account after the mention", true, 1, false, false, 0],
    ["unlinked account after the mention", false, 1, true, false, 0],
    ["linked account before the mention, delivered later", true, -1, true, false, 0],
    ["disabled linked account", true, 1, true, true, 0],
    ["linked account after the comment but before mention processing", true, 1, false, false, 50],
  ] as const)("processes a messenger reply with %s", async (_title, linked, offset, stillOpen, disabled, writeDelayMs) => {
    // The inbound reply is stored even if its target has no agent to wake.
    await db.task.update({
      where: { uuid: targets.task }, data: { assigneeType: null, assigneeUuid: null },
    });
    const open = await mention("task", { writeDelayMs });
    const externalUser = "sender";
    if (linked) {
      await db.externalUserIdentity.create({ data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser } });
    }
    if (disabled) await db.user.update({ where: { uuid: personUuid }, data: { status: "disabled" } });
    const originalAt = new Date(+open.createdAt + offset);
    await deliverMessengerReply(externalUser, originalAt, offset < 0);
    expect(await mentions("task")).toEqual(stillOpen ? [expect.objectContaining({ uuid: open.uuid })] : []);
  }, 30_000);

  it("ignores a copied messenger marker on a comment from an unrelated author", async () => {
    const open = await mention("task");
    await db.externalUserIdentity.create({
      data: { provider: providerId, companyUuid, userUuid: personUuid, externalUser: "sender" },
    });
    const marker = { provider: providerId, externalUserId: "sender", originalAt: new Date().toISOString() };
    await comment("task", "Copied reply\n\n~~~external-comms\n" + JSON.stringify(marker) + "\n~~~", otherPersonUuid);
    expect(await mentions("task")).toMatchObject([{ uuid: open.uuid }]);
  });
});
