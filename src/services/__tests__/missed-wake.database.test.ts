// Messages that found the agent, or the folder they were meant for, offline: kept, settled and delivered, on a real database.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMentionMarker } from "@/lib/mention-format";
import type { AgentAuthContext } from "@/types/auth";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { countLockWaits, createWorld, startDatabase, startPostgresDatabase, type World } from "../design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

const databaseUrl = process.env.RESEARCH_DATABASE_URL;
const APP = `missed-wake-${process.pid}`;
const backends = [
  { name: "PGlite", start: startDatabase, overlaps: false },
  ...(databaseUrl ? [{ name: "PostgreSQL", start: () => startPostgresDatabase(databaseUrl, "missed_wake", APP), overlaps: true }] : []),
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOST = "river";

type Item = { type: "task" | "idea" | "proposal" | "document"; uuid: string; title: string };
type Folder = { instanceUuid: string; connectionUuid: string; host: string; cwd: string };
type Missed = { action: string; actorName: string; message: string; sentAt: string; entityType: string; entityUuid: string; entityTitle: string; approvalRequestUuid?: string };

describe.each(backends)("missed messages on $name", { timeout: 30_000 }, ({ start, overlaps }) => {
  let db: PrismaClient;
  let backend: ReturnType<typeof start> | undefined;
  let w: World;
  let agent: AgentAuthContext;
  let home: Folder;
  let ideaUuid: string;
  let now: number;
  let missed: typeof import("../missed-wake.service");
  let notifications: typeof import("../notification.service");
  let mentions: typeof import("../mention.service");
  let listener: typeof import("../notification-listener");
  let tasks: typeof import("../task.service");
  let pins: typeof import("../assignment-target.service");
  let approvals: typeof import("../approval-request.service");
  let notices: typeof import("../idea-notice.service");
  let blocks: typeof import("../task-block.service");
  let bus: typeof import("@/lib/event-bus");
  let sessions: typeof import("../daemon-session.service");

  beforeAll(async () => {
    vi.stubEnv("REDIS_URL", "");
    vi.stubEnv("REDIS_HOST", "");
    backend = start();
    ({ db } = await backend);
    state.db = db;
    [missed, notifications, mentions, listener, tasks, pins, approvals, notices, blocks, bus, sessions] = await Promise.all([
      import("../missed-wake.service"), import("../notification.service"), import("../mention.service"),
      import("../notification-listener"), import("../task.service"), import("../assignment-target.service"),
      import("../approval-request.service"), import("../idea-notice.service"), import("../task-block.service"), import("@/lib/event-bus"),
      import("../daemon-session.service"),
    ]);
    // The live path of an assignment runs only from the listener.
    listener.startNotificationListener();
  }, 60_000);
  afterAll(async () => { vi.unstubAllEnvs(); await (await backend?.catch(() => undefined))?.stop(); }, 60_000);

  beforeEach(async () => {
    now = Date.now();
    // A pass reads every waiting message of the database.
    await db.missedWake.deleteMany({});
    w = await createWorld(db);
    agent = await w.newAgent("Ari", ["developer_agent"]);
    ideaUuid = await w.newIdea({ title: "Export" });
    home = await folder("/home");
  });
  afterEach(() => { state.db = db; vi.restoreAllMocks(); });

  // ===== The agent's folders =====

  /** A folder of the agent that a daemon has connected from. Offline, unless told otherwise. */
  async function folder(cwd: string, over: { host?: string; online?: boolean; agentUuid?: string; clientType?: string } = {}): Promise<Folder> {
    const place = { companyUuid: w.companyUuid, agentUuid: over.agentUuid ?? agent.actorUuid, host: over.host ?? HOST, cwd };
    const instance = await db.agentInstance.create({ data: place });
    const connection = await db.daemonConnection.create({ data: {
      ...place, agentInstanceUuid: instance.uuid, clientType: over.clientType ?? "claude_code",
      status: over.online ? "online" : "offline", lastSeenAt: new Date(now + 30 * DAY),
    } });
    return { instanceUuid: instance.uuid, connectionUuid: connection.uuid, host: place.host, cwd };
  }
  const setOnline = (place: Folder, online = true) =>
    db.daemonConnection.update({ where: { uuid: place.connectionUuid }, data: { status: online ? "online" : "offline" } });

  // ===== What a message can be about =====

  const newTask = async (title = "Build", data: Partial<Prisma.TaskUncheckedCreateInput> = {}): Promise<Item> => ({
    type: "task", title,
    uuid: (await db.task.create({ data: {
      companyUuid: w.companyUuid, projectUuid: w.projectUuid, title, status: "open", createdByUuid: w.person.actorUuid, ...data,
    } })).uuid,
  });
  /** A task of the idea, through the proposal that made it. */
  const ideaTask = async (title = "Build", data: Partial<Prisma.TaskUncheckedCreateInput> = {}, idea = ideaUuid) =>
    newTask(title, { proposalUuid: await w.newProposal([idea], { status: "approved" }), ...data });
  const idea = (): Item => ({ type: "idea", uuid: ideaUuid, title: "Export" });

  // ===== The messages =====

  const person = () => ({ actorType: "user", actorUuid: w.person.actorUuid, actorName: "person" });
  const base = (about: Item) => ({
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project",
    recipientType: "agent", recipientUuid: agent.actorUuid,
    entityType: about.type, entityUuid: about.uuid, entityTitle: about.title,
  });
  /** A comment by the person that mentions the agent, with a typed folder when `pin` is given. */
  async function mention(about: Item, text = "please look", pin?: Pick<Folder, "host" | "cwd">) {
    const content = `${buildMentionMarker("Ari", "agent", agent.actorUuid, pin?.host, pin?.cwd)} ${text}`;
    const comment = await db.comment.create({ data: {
      companyUuid: w.companyUuid, targetType: about.type, targetUuid: about.uuid, content, authorType: "user", authorUuid: w.person.actorUuid,
    } });
    await mentions.createMentions({
      companyUuid: w.companyUuid, sourceType: "comment", sourceUuid: comment.uuid, content, ...person(),
      projectUuid: w.projectUuid, entityTitle: about.title, auth: w.person,
    });
  }
  /** An activity as the services publish it, handled as the listener handles it. */
  const activity = (about: Item, action: string, value?: unknown) => listener.handleActivity({
    uuid: randomUUID(), companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: about.type, targetUuid: about.uuid,
    ...person(), action, value,
  });
  /** Assigns the task to the agent as a person does, and waits until the listener has delivered it. */
  async function assign(task: Item, pin: import("../assignment-target.service").AssignmentPin = {}) {
    await tasks.claimTaskWithAssignmentActivity({
      companyUuid: w.companyUuid, taskUuid: task.uuid, assigneeType: "agent", assigneeUuid: agent.actorUuid, ...pin,
    }, { actorType: "user", actorUuid: w.person.actorUuid, value: pins.pinActivityValue(agent.actorUuid, pin) });
    await vi.waitFor(async () => {
      const { assignmentActivityUuid } = await db.task.findUniqueOrThrow({ where: { uuid: task.uuid } });
      expect((await db.taskAssignmentDelivery.findUniqueOrThrow({ where: { activityUuid: assignmentActivityUuid! } })).deliveredAt).not.toBeNull();
    }, { timeout: 10_000, interval: 20 });
  }
  /** The agent asks the person, and the person answers. */
  async function approvalAnswer(about: Item, question = "Merge it?") {
    const { request } = await approvals.createRequest({
      companyUuid: w.companyUuid, actor: { type: "agent", uuid: agent.actorUuid }, targetType: about.type as "task", targetUuid: about.uuid,
      question, options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }],
      addressees: [{ type: "user", uuid: w.person.actorUuid }],
    });
    await approvals.answerRequest({ auth: w.person, requestUuid: request.uuid, optionId: "yes" });
    return request.uuid;
  }
  /** A message from Chorus itself, as the pull request services send it. */
  const systemNotice = (about: Item, text: string, pullRequests?: { hostId: string; repoKey: string; number: number }[]) => notices.sendOnce({
    companyUuid: w.companyUuid, projectUuid: w.projectUuid, projectName: "project",
    to: [{ recipient: { type: "agent", uuid: agent.actorUuid }, target: { ...about, type: about.type as "task" } }],
    action: "pull_request_news", text, pullRequests, asComment: false,
  }, async () => "due", async () => undefined);

  // ===== What was kept and what was sent =====

  const kept = () => db.missedWake.findMany({
    where: { companyUuid: w.companyUuid }, orderBy: [{ sentAt: "asc" }, { uuid: "asc" }], include: { notification: true },
  });
  const states = async () => (await kept()).map((row) => `${row.notification.action}:${row.state}`);
  const wakes = async () => (await db.daemonSessionTurn.findMany({
    where: { session: { companyUuid: w.companyUuid } }, orderBy: { id: "asc" }, include: { session: true },
  })).map((turn) => {
    const context = (turn.wakeContext as { notification: { action: string; entityUuid: string; uuid: string; missed?: Missed[] } } | null)?.notification;
    return { ...turn, action: context?.action, about: context?.entityUuid, missed: context?.missed ?? [] };
  });
  /** The agent is back in this folder, and the scheduler's loop comes around. */
  async function back(place: Folder = home, at?: Date) {
    await setOnline(place);
    await missed.runMissedWakePass(at);
  }
  /** Moves the time of a kept message, so that an order or an age doesn't depend on the speed of the test. */
  const sentAgo = async (index: number, ms: number) => {
    const row = (await kept())[index];
    await db.missedWake.update({ where: { uuid: row.uuid }, data: { sentAt: new Date(now - ms) } });
    await db.notification.update({ where: { uuid: row.notificationUuid }, data: { createdAt: new Date(now - ms) } });
  };

  describe("each kind of message wakes the agent when it is back", () => {
    it("a mention", async () => {
      const task = await newTask();
      await mention(task, "please check the numbers");
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["mentioned:waiting"]);

      await back();
      expect(await wakes()).toMatchObject([{
        trigger: "mentioned", status: "pending", action: "mentioned", about: task.uuid,
        wakeTargetConnectionUuid: home.connectionUuid, wakeRuntimeCwd: "/home",
        session: { originConnectionUuid: home.connectionUuid },
        missed: [{ action: "mentioned", actorName: "person", entityType: "task", entityUuid: task.uuid, entityTitle: "Build" }],
      }]);
      const [row] = await kept();
      const [wake] = await wakes();
      expect(row).toMatchObject({ state: "sent", turnUuid: wake.uuid, itemType: "task", itemUuid: task.uuid });
      expect(wake.wakeNotificationUuid).toBe(row.notificationUuid);
      expect(wake.missed[0].message).toContain("please check the numbers");
      // The time of the message, not of the wake.
      expect(row.sentAt).toEqual(row.notification.createdAt);
      expect(wake.missed[0].sentAt).toBe(row.notification.createdAt.toISOString());
    });

    it("a message about a pull request", async () => {
      const task = await newTask();
      expect(await systemNotice(task, "Pull request acme/web#12 has a new review.")).toBe("sent");
      expect(await states()).toEqual(["mentioned:waiting"]);
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "mentioned", about: task.uuid, missed: [{ actorName: "Chorus", message: "Pull request acme/web#12 has a new review." }] }]);
    });

    it("an assigned task", async () => {
      const task = await newTask();
      await assign(task);
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["task_assigned:waiting"]);
      expect((await kept())[0]).toMatchObject({ assignedWhenSent: true, closedWhenSent: false });
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "task_assigned", action: "task_assigned", about: task.uuid, missed: [{ action: "task_assigned" }] }]);
    });

    it("an answered question round", async () => {
      const task = await newTask();
      const round = await db.questionRound.create({ data: {
        companyUuid: w.companyUuid, targetType: "task", targetUuid: task.uuid, roundNumber: 1, status: "answered",
        createdByType: "agent", createdByUuid: agent.actorUuid, addressees: [{ type: "user", uuid: w.person.actorUuid }],
      } });
      await activity(task, "questions_answered", { roundUuid: round.uuid, roundNumber: 1 });
      expect(await states()).toEqual(["questions_answered:waiting"]);
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "questions_answered", about: task.uuid, missed: [{ action: "questions_answered" }] }]);
    });

    it("answered elaboration questions", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent", assigneeUuid: agent.actorUuid } });
      await activity(idea(), "elaboration_answered");
      expect(await states()).toEqual(["elaboration_answered:waiting"]);
      expect((await kept())[0]).toMatchObject({ itemType: "idea", itemUuid: ideaUuid, assignedWhenSent: true });
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "elaboration", about: ideaUuid }]);
    });

    it("an approved proposal, which counts to its idea", async () => {
      const proposalUuid = (await db.proposal.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Plan", inputType: "idea", inputUuids: [ideaUuid],
        createdByUuid: agent.actorUuid, createdByType: "agent", status: "approved",
      } })).uuid;
      await activity({ type: "proposal", uuid: proposalUuid, title: "Plan" }, "approved", { reviewNote: "Go" });
      expect(await states()).toEqual(["proposal_approved:waiting"]);
      expect((await kept())[0]).toMatchObject({ itemType: "idea", itemUuid: ideaUuid });
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "task_assigned", action: "proposal_approved", about: proposalUuid, missed: [{ message: 'Proposal "Plan" has been approved. Note: Go' }] }]);
    });

    it("an answer to an approval request", async () => {
      const task = await newTask();
      await setOnline(home);
      const requestUuid = await approvalAnswer(task);
      // The agent was online when it asked and offline when the answer came.
      expect(await states()).toEqual([]);
      await db.daemonSessionTurn.deleteMany({ where: { session: { companyUuid: w.companyUuid } } });
      await db.notification.deleteMany({ where: { companyUuid: w.companyUuid } });
      await setOnline(home, false);
      const second = await approvalAnswer(task, "And deploy?");
      expect(second).not.toBe(requestUuid);
      expect(await states()).toEqual(["mentioned:waiting"]);
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "mentioned", about: task.uuid, missed: [{ approvalRequestUuid: second }] }]);
    });

    it("the end of a block", async () => {
      const task = await newTask("Build", { status: "in_progress", assigneeType: "agent", assigneeUuid: agent.actorUuid });
      await blocks.setTaskBlock(w.person, task.uuid, { reason: "Waiting for the files" });
      expect(await blocks.clearTaskBlock(w.person, task.uuid)).toEqual({ cleared: true });
      expect(await states()).toEqual(["mentioned:waiting"]);
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "mentioned", about: task.uuid }]);
    });

    // The choice of the connection reads outside the sender's transaction, which the one connection of PGlite can't serve.
    it.runIf(overlaps)("a notification stored in the sender's transaction", async () => {
      const task = await newTask();
      const params = { ...base(task), ...person(), action: "mentioned", message: "from another channel" };
      const stored = await db.$transaction((tx) => notifications.storeNotificationInTx(tx as never, params, true));
      await stored?.publish();
      // Only in the app: such a notification never wakes, so nothing is kept for it.
      await db.$transaction((tx) => notifications.createInAppNotificationInTx(tx as never, { ...params, message: "only to read" }));
      expect(await db.notification.count({ where: { entityUuid: task.uuid } })).toBe(2);
      expect((await kept()).map((row) => row.notification.message)).toEqual(["from another channel"]);
      await back();
      expect(await wakes()).toMatchObject([{ trigger: "mentioned", about: task.uuid, missed: [{ message: "from another channel" }] }]);
    });

    it.runIf(overlaps)("keeps nothing when the sender's transaction fails", async () => {
      const task = await newTask();
      const params = { ...base(task), ...person(), action: "mentioned", message: "never sent" };
      await expect(db.$transaction(async (tx) => {
        await notifications.storeNotificationInTx(tx as never, params, true);
        throw new Error("the sender failed");
      })).rejects.toThrow("the sender failed");
      expect(await db.notification.count({ where: { entityUuid: task.uuid } })).toBe(0);
      expect(await kept()).toEqual([]);
    });

    it("a notification stored directly, and one of a batch", async () => {
      const [first, second] = [await newTask("One"), await newTask("Two")];
      await notifications.create({ ...base(first), ...person(), action: "task_reopened", message: "reopened" });
      await notifications.createBatch([{ ...base(second), ...person(), action: "task_verified", message: "verified" }]);
      expect(await states()).toEqual(["task_reopened:waiting", "task_verified:waiting"]);
      await back();
      expect((await wakes()).map((wake) => wake.about).sort()).toEqual([first.uuid, second.uuid].sort());
    });
  });

  describe("one wake per task or idea", () => {
    it("names each message of one task with its sender, time and subject, oldest first", async () => {
      const task = await newTask();
      await mention(task, "first");
      await mention(task, "second");
      await systemNotice(task, "third, from Chorus");
      await sentAgo(0, 30 * MINUTE);
      await sentAgo(1, 20 * MINUTE);
      await sentAgo(2, 10 * MINUTE);
      await back();
      const [wake, ...more] = await wakes();
      expect(more).toEqual([]);
      expect(wake.missed.map(({ actorName, sentAt, entityType, entityUuid, entityTitle, message }) => [actorName, sentAt, `${entityType} ${entityUuid} ${entityTitle}`, message])).toEqual([
        ["person", new Date(now - 30 * MINUTE).toISOString(), `task ${task.uuid} Build`, 'person mentioned you: "@Ari first"'],
        ["person", new Date(now - 20 * MINUTE).toISOString(), `task ${task.uuid} Build`, 'person mentioned you: "@Ari second"'],
        ["Chorus", new Date(now - 10 * MINUTE).toISOString(), `task ${task.uuid} Build`, "third, from Chorus"],
      ]);
      expect(await states()).toEqual(["mentioned:sent", "mentioned:sent", "mentioned:sent"]);
      // Of several messages of a kind, the wake is made from the newest.
      expect(wake.wakeNotificationUuid).toBe((await kept())[2].notificationUuid);
      expect(new Set((await kept()).map((row) => row.turnUuid))).toEqual(new Set([wake.uuid]));
    });

    it("is made from the assignment when a mention came with it, in either order", async () => {
      for (const assignFirst of [true, false]) {
        const task = await newTask();
        if (assignFirst) await assign(task);
        await mention(task);
        if (!assignFirst) await assign(task);
        await missed.runMissedWakePass();
        expect((await wakes()).filter((wake) => wake.about === task.uuid)).toEqual([]);
        await back();
        const mine = (await wakes()).filter((wake) => wake.about === task.uuid);
        expect(mine).toMatchObject([{ trigger: "task_assigned", action: "task_assigned" }]);
        expect(mine[0].missed.map((one) => one.action).sort()).toEqual(["mentioned", "task_assigned"]);
        await setOnline(home, false);
      }
    });

    it("is made from the answer to an approval request when a mention followed it", async () => {
      const task = await newTask();
      const requestUuid = await approvalAnswer(task);
      await mention(task, "and one more thing");
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await back();
      const [wake, ...more] = await wakes();
      expect(more).toEqual([]);
      // The prompt shows the whole answer: it is the wake's own message.
      const answer = await db.notification.findUniqueOrThrow({ where: { uuid: wake.wakeNotificationUuid! } });
      expect(answer).toMatchObject({ approvalRequestUuid: requestUuid });
      expect(wake.missed.map((one) => one.approvalRequestUuid)).toEqual([requestUuid, undefined]);
      expect(wake.missed[1].message).toContain("and one more thing");
    });

    it("gives three wakes for three tasks of one idea, in the order of their oldest message", async () => {
      const [first, second, third] = [await ideaTask("A"), await ideaTask("B"), await ideaTask("C")];
      await mention(third, "c");
      await mention(first, "a, early");
      await mention(second, "b");
      await mention(first, "a, late");
      // Stored order: third, first, second, first.
      await sentAgo(0, 10 * MINUTE);
      await sentAgo(1, 30 * MINUTE);
      await sentAgo(2, 20 * MINUTE);
      await sentAgo(3, MINUTE);
      await back();
      const sent = await wakes();
      expect(sent.map((wake) => wake.about)).toEqual([first.uuid, second.uuid, third.uuid]);
      expect(sent.map((wake) => wake.missed.length)).toEqual([2, 1, 1]);
      expect(new Set(sent.map((wake) => wake.uuid)).size).toBe(3);
    });

    it("counts a message on the idea and one on its proposal as one", async () => {
      const proposalUuid = await w.newProposal([ideaUuid]);
      await mention(idea(), "on the idea");
      await mention({ type: "proposal", uuid: proposalUuid, title: "Proposal" }, "on the proposal");
      expect((await kept()).map((row) => `${row.itemType}:${row.itemUuid}`)).toEqual([`idea:${ideaUuid}`, `idea:${ideaUuid}`]);
      await back();
      expect((await wakes()).map((wake) => wake.missed.length)).toEqual([2]);
    });

    it("keeps a document without an idea by itself", async () => {
      const document: Item = { type: "document", uuid: await w.newDocument("Notes"), title: "Notes" };
      await mention(document);
      expect(await kept()).toMatchObject([{ itemType: "document", itemUuid: document.uuid }]);
      await back();
      expect(await wakes()).toMatchObject([{ about: document.uuid }]);
    });

    it("shortens a long text in the list", async () => {
      const task = await newTask();
      await notifications.create({ ...base(task), ...person(), action: "mentioned", message: "x".repeat(2000) });
      await back();
      expect((await wakes())[0].missed[0].message).toBe(`${"x".repeat(499)}…`);
    });
  });

  describe("a message for an offline folder waits for that folder", () => {
    let other: Folder;
    beforeEach(async () => { other = await folder("/other"); });

    /** Sends with `send` while only /home is online, and expects the wake in `place` only once that is back. */
    async function waitsFor(place: Folder, send: () => Promise<unknown>, runtimeCwd = place.cwd) {
      await setOnline(home);
      await send();
      await missed.runMissedWakePass();
      // Online in another folder: nothing is sent there.
      expect(await wakes()).toEqual([]);
      expect((await kept()).map((row) => row.state)).toEqual(["waiting"]);
      await back(place);
      expect(await wakes()).toMatchObject([{
        wakeTargetConnectionUuid: place.connectionUuid, wakeRuntimeCwd: runtimeCwd,
        session: { originConnectionUuid: place.connectionUuid, runtimeCwd },
      }]);
    }

    it("a folder typed into a mention", async () => {
      const task = await newTask();
      await waitsFor(other, () => mention(task, "in the other folder", other));
      expect((await kept())[0].target).toMatchObject({ pinnedHost: HOST, pinnedCwd: "/other" });
    });

    it("the sender's fixed folder for the project", async () => {
      const task = await newTask();
      const lake = await folder("/daemon", { host: "lake" });
      await waitsFor(lake, () => notifications.create({
        ...base(task), ...person(), action: "mentioned", message: "in the project folder",
        resolvedCwdAgentUuid: agent.actorUuid, resolvedCwdSource: "project_fixed", resolvedCwdHost: "lake",
        resolvedRuntimeCwd: "/srv/project", resolvedCwdAvailability: "offline",
      }), "/srv/project");
    });

    it("a temporary folder", async () => {
      const task = await newTask("Build", { status: "assigned", assigneeType: "agent", assigneeUuid: agent.actorUuid });
      const lake = await folder("/daemon", { host: "lake" });
      await waitsFor(lake, () => activity(task, "assigned", {
        temporaryAgentUuid: agent.actorUuid, temporaryHost: "lake", temporaryRuntimeCwd: "/tmp/run-7",
      }), "/tmp/run-7");
    });

    it("the folder an assignment is pinned to", async () => {
      const task = await newTask();
      await waitsFor(other, () => assign(task, { instanceUuid: other.instanceUuid }));
    });

    it("the folder of the idea, for a message on its task", async () => {
      await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "agent_instance", assigneeUuid: other.instanceUuid } });
      const task = await ideaTask();
      await waitsFor(other, () => mention(task));
    });

    it("stores every field that the choice of the connection reads, and nothing of the notification", async () => {
      const task = await ideaTask();
      const target = {
        sessionAnchorHint: `task:${task.uuid}`, pinnedHost: HOST, pinnedCwd: "/other",
        temporaryAgentUuid: agent.actorUuid, temporaryHost: "lake", temporaryRuntimeCwd: "/tmp/run-7",
        resolvedCwdAgentUuid: agent.actorUuid, resolvedCwdSource: "project_fixed", resolvedCwdHost: "lake",
        resolvedRuntimeCwd: "/srv/project", resolvedCwdAvailability: "offline" as const,
        resumeOwnSession: true, useAssignmentPinOrder: true,
      };
      await notifications.create({ ...base(task), ...person(), action: "mentioned", message: "all of them", ...target });
      await notifications.create({ ...base(task), ...person(), action: "mentioned", message: "none of them" });
      expect((await kept()).map((row) => row.target)).toEqual([target, {
        sessionAnchorHint: null, pinnedHost: null, pinnedCwd: null, temporaryAgentUuid: null, temporaryHost: null, temporaryRuntimeCwd: null,
        resolvedCwdAgentUuid: null, resolvedCwdSource: null, resolvedCwdHost: null, resolvedRuntimeCwd: null, resolvedCwdAvailability: null,
        resumeOwnSession: false, useAssignmentPinOrder: false,
      }]);
    });

    it("starts the run in the conversation that the sender named", async () => {
      const task = await ideaTask();
      await notifications.create({ ...base(task), ...person(), action: "mentioned", message: "in the task's conversation", sessionAnchorHint: `task:${task.uuid}` });
      await notifications.create({ ...base(await ideaTask("Other")), ...person(), action: "mentioned", message: "in the idea's conversation" });
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await back();
      expect((await wakes()).map((wake) => wake.session.sessionId)).toEqual([`task:${task.uuid}`, ideaUuid]);
    });

    it("ignores a typed folder for a message from Chorus, as when the message was new", async () => {
      const task = await newTask();
      await notifications.create({
        ...base(task), ...person(), action: "mentioned", message: "resume", resumeOwnSession: true, pinnedHost: HOST, pinnedCwd: "/other",
      });
      await back(home);
      expect(await wakes()).toMatchObject([{ wakeTargetConnectionUuid: home.connectionUuid }]);
    });

    it("doesn't hold back the message of the same task that can be delivered", async () => {
      const task = await newTask();
      await mention(task, "for home", home);
      await mention(task, "for the other folder", other);
      await back(home);
      expect(await wakes()).toMatchObject([{ wakeTargetConnectionUuid: home.connectionUuid, wakeRuntimeCwd: "/home" }]);
      expect((await wakes())[0].missed.map((one) => one.message)).toEqual(['person mentioned you: "@Ari for home"']);
      expect((await kept()).map((row) => row.state).sort()).toEqual(["sent", "waiting"]);

      await back(other);
      expect((await wakes()).map((wake) => [wake.wakeTargetConnectionUuid, wake.missed.length])).toEqual([
        [home.connectionUuid, 1], [other.connectionUuid, 1],
      ]);
    });

    it("starts each run in its own folder when both are back", async () => {
      const task = await newTask();
      await mention(task, "for home", home);
      await mention(task, "for the other folder", other);
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await setOnline(other);
      await back(home);
      expect((await wakes()).map((wake) => [wake.wakeTargetConnectionUuid, wake.wakeRuntimeCwd, wake.missed.map((one) => one.message)])).toEqual([
        [home.connectionUuid, "/home", ['person mentioned you: "@Ari for home"']],
        [other.connectionUuid, "/other", ['person mentioned you: "@Ari for the other folder"']],
      ]);
    });

    it("gives one wake for two messages that start in the same folder, one with and one without a pin", async () => {
      const task = await newTask();
      await mention(task, "pinned", home);
      await mention(task, "not pinned");
      await back(home);
      expect((await wakes()).map((wake) => wake.missed.length)).toEqual([2]);
    });
  });

  describe("settled: what needs no wake any more", () => {
    /** One pass while the agent is still offline, then one when it is back: settled messages end in the first. */
    async function outcome() {
      await missed.runMissedWakePass();
      const offline = await states();
      await back();
      return { offline, wakes: (await wakes()).length, states: await states() };
    }
    const mine = { assigneeType: "agent", get assigneeUuid() { return agent.actorUuid; } };

    describe("finished or closed", () => {
      it.each(["done", "closed"])("ends a message on a task that is %s now", async (status) => {
        const task = await newTask();
        await mention(task);
        await db.task.update({ where: { uuid: task.uuid }, data: { status } });
        expect(await outcome()).toEqual({ offline: ["mentioned:settled"], wakes: 0, states: ["mentioned:settled"] });
        expect((await kept())[0].endedAt).not.toBeNull();
      });

      it("wakes for a mention on a task that was already done", async () => {
        const task = await newTask("Build", { status: "done" });
        await mention(task, "one more question about this");
        expect((await kept())[0]).toMatchObject({ closedWhenSent: true });
        expect(await outcome()).toEqual({ offline: ["mentioned:waiting"], wakes: 1, states: ["mentioned:sent"] });
      });

      it("ends a message on an idea that was closed, and on a proposal of it", async () => {
        const proposalUuid = await w.newProposal([ideaUuid]);
        await mention(idea());
        await mention({ type: "proposal", uuid: proposalUuid, title: "Proposal" });
        await db.idea.update({ where: { uuid: ideaUuid }, data: { status: "closed" } });
        expect(await outcome()).toMatchObject({ wakes: 0, states: ["mentioned:settled", "mentioned:settled"] });
      });

      it("ends a message on something that was deleted, but never one on a document that still exists", async () => {
        const task = await newTask();
        const document: Item = { type: "document", uuid: await w.newDocument("Notes"), title: "Notes" };
        await mention(task);
        await mention(document);
        await sentAgo(0, 2 * MINUTE);
        await sentAgo(1, MINUTE);
        await db.task.delete({ where: { uuid: task.uuid } });
        expect(await outcome()).toEqual({ offline: ["mentioned:settled", "mentioned:waiting"], wakes: 1, states: ["mentioned:settled", "mentioned:sent"] });
      });

      it("ends a message on a document that was deleted later", async () => {
        const document: Item = { type: "document", uuid: await w.newDocument("Notes"), title: "Notes" };
        await mention(document);
        expect(await kept()).toMatchObject([{ closedWhenSent: false }]);
        await db.document.delete({ where: { uuid: document.uuid } });
        expect(await outcome()).toMatchObject({ wakes: 0, states: ["mentioned:settled"] });
      });
    });

    describe("pull requests merged or closed", () => {
      const ref = (number: number) => ({ hostId: "github.com", repoKey: "acme/web", number });
      let repositoryUuid: string;
      beforeEach(async () => {
        repositoryUuid = (await db.ideaRepository.create({ data: {
          companyUuid: w.companyUuid, ideaUuid, hostId: "github.com", repo: "Acme/Web", repoKey: "acme/web", url: "https://github.com/Acme/Web",
          addedByType: "user", addedByUuid: w.person.actorUuid,
        } })).uuid;
      });
      /** A recorded pull request with the status that the agent reported last. */
      const pullRequest = (number: number, reportedStatus: string) => db.ideaBranch.create({ data: {
        companyUuid: w.companyUuid, repositoryUuid, branch: `idea/b-${number}`, prNumber: number, prUrl: `https://github.com/Acme/Web/pull/${number}`,
        reportedStatus, reportedByType: "agent", reportedByUuid: agent.actorUuid, reportedAt: new Date(now - HOUR),
      } });
      const report = (number: number, reportedStatus: string) => db.ideaBranch.updateMany({
        where: { repositoryUuid, prNumber: number }, data: { reportedStatus, reportedAt: new Date() },
      });

      it.each(["merged", "closed"])("ends a message about a pull request that is %s now", async (status) => {
        const task = await ideaTask();
        await pullRequest(12, "open");
        await systemNotice(task, "Pull request Acme/Web#12 has a failed check.", [ref(12)]);
        expect((await kept())[0].openPullRequests).toEqual([ref(12)]);
        await report(12, status);
        expect(await outcome()).toEqual({ offline: ["mentioned:settled"], wakes: 0, states: ["mentioned:settled"] });
      });

      it("wakes for the news that a pull request was merged", async () => {
        const task = await ideaTask();
        await pullRequest(12, "merged");
        await systemNotice(task, "Pull request Acme/Web#12 was merged. Continue with the next task.", [ref(12)]);
        // Nothing of it was open when the message came, so a merge can't settle it.
        expect((await kept())[0].openPullRequests).toEqual([]);
        expect(await outcome()).toEqual({ offline: ["mentioned:waiting"], wakes: 1, states: ["mentioned:sent"] });
      });

      it("ends \"take these PRs out of draft\" after all were merged, not after only some", async () => {
        const [all, some] = [await ideaTask("All"), await ideaTask("Some")];
        for (const number of [1, 2, 3, 4]) await pullRequest(number, "draft");
        await systemNotice(all, "Take these PRs out of draft: #1, #2", [ref(1), ref(2)]);
        await systemNotice(some, "Take these PRs out of draft: #3, #4", [ref(3), ref(4)]);
        await sentAgo(0, 2 * MINUTE);
        await sentAgo(1, MINUTE);
        for (const number of [1, 2, 3]) await report(number, "merged");
        expect(await outcome()).toEqual({ offline: ["mentioned:settled", "mentioned:waiting"], wakes: 1, states: ["mentioned:settled", "mentioned:sent"] });
        expect((await wakes())[0].about).toBe(some.uuid);
      });

      it("wakes while a pull request is still open, and for a pull request nothing is known about", async () => {
        const task = await ideaTask();
        await pullRequest(12, "open");
        await systemNotice(task, "Pull request Acme/Web#12 has a failed check.", [ref(12), ref(99)]);
        expect((await kept())[0].openPullRequests).toEqual([ref(12), ref(99)]);
        await report(12, "merged");
        expect(await outcome()).toMatchObject({ wakes: 1 });
      });
    });

    describe("given to someone else or released", () => {
      it.each([
        ["given to another agent", async () => ({ assigneeType: "agent", assigneeUuid: (await w.newAgent("Sage", ["developer_agent"])).actorUuid })],
        ["given to a person", async () => ({ assigneeType: "user", assigneeUuid: w.person.actorUuid })],
        ["released", async () => ({ assigneeType: null, assigneeUuid: null, status: "open" })],
      ])("ends a message on a task of the agent that was %s", async (_name, change) => {
        const task = await newTask("Build", { status: "in_progress", ...mine });
        await mention(task);
        expect((await kept())[0]).toMatchObject({ assignedWhenSent: true });
        await db.task.update({ where: { uuid: task.uuid }, data: await change() });
        expect(await outcome()).toEqual({ offline: ["mentioned:settled"], wakes: 0, states: ["mentioned:settled"] });
      });

      it("wakes when the task wasn't the agent's, whoever has it now", async () => {
        const task = await newTask();
        await mention(task);
        expect((await kept())[0]).toMatchObject({ assignedWhenSent: false });
        await db.task.update({ where: { uuid: task.uuid }, data: { status: "assigned", assigneeType: "user", assigneeUuid: w.person.actorUuid } });
        expect(await outcome()).toMatchObject({ wakes: 1 });
      });

      it("wakes when the task is still the agent's, also in one folder of it", async () => {
        const task = await newTask("Build", { status: "in_progress", ...mine });
        await mention(task);
        await db.task.update({ where: { uuid: task.uuid }, data: { assigneeType: "agent_instance", assigneeUuid: home.instanceUuid } });
        expect(await outcome()).toMatchObject({ wakes: 1 });
      });

      it("ends a message on an idea that went to someone else", async () => {
        await db.idea.update({ where: { uuid: ideaUuid }, data: mine });
        await mention(idea());
        await db.idea.update({ where: { uuid: ideaUuid }, data: { assigneeType: "user", assigneeUuid: w.person.actorUuid } });
        expect(await outcome()).toMatchObject({ wakes: 0, states: ["mentioned:settled"] });
      });
    });

    describe("assigned again", () => {
      it("wakes only the new folder for a task that was moved to another folder of the same agent", async () => {
        const other = await folder("/other");
        const task = await newTask();
        await assign(task, { instanceUuid: home.instanceUuid });
        await sentAgo(0, MINUTE);
        await assign(task, { instanceUuid: other.instanceUuid });
        expect(await states()).toEqual(["task_assigned:waiting", "task_assigned:waiting"]);

        await back(home);
        expect(await wakes()).toEqual([]);
        expect(await states()).toEqual(["task_assigned:settled", "task_assigned:waiting"]);
        await back(other);
        expect(await wakes()).toMatchObject([{ wakeTargetConnectionUuid: other.connectionUuid, wakeRuntimeCwd: "/other" }]);
      });

      it("doesn't end a mention on the task, only the older assignment", async () => {
        const task = await newTask();
        await assign(task);
        await mention(task);
        await sentAgo(0, 2 * MINUTE);
        await sentAgo(1, MINUTE);
        await assign(task);
        await back();
        expect(await states()).toEqual(["task_assigned:settled", "mentioned:sent", "task_assigned:sent"]);
        expect((await wakes()).map((wake) => [wake.action, wake.missed.length])).toEqual([["task_assigned", 2]]);
      });
    });

    describe("blocked", () => {
      it.each(["assigned", "reopened"])("ends the message that a task was %s once the task is blocked", async (action) => {
        const task = await newTask("Build", { status: "assigned", ...mine });
        if (action === "assigned") await activity(task, "assigned");
        else await activity(task, "reopened");
        expect(await states()).toEqual([`task_${action}:waiting`]);
        await blocks.setTaskBlock(w.person, task.uuid, { reason: "Waiting for the files" });
        expect(await outcome()).toMatchObject({ wakes: 0, states: [`task_${action}:settled`] });
      });

      it("wakes for a mention on a blocked task", async () => {
        const task = await newTask("Build", { status: "assigned", ...mine });
        await mention(task);
        await blocks.setTaskBlock(w.person, task.uuid, { reason: "Waiting for the files" });
        expect(await outcome()).toMatchObject({ wakes: 1 });
      });
    });

    describe("the agent acted", () => {
      /** A run of the agent in this conversation that started `startedAgo` before now. */
      const run = async (sessionId: string, startedAgo: number, data: Partial<Prisma.DaemonSessionTurnUncheckedCreateInput> = {}) => {
        const session = await db.daemonSession.upsert({
          where: { agentUuid_sessionId: { agentUuid: agent.actorUuid, sessionId } }, update: {},
          create: { companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId, originConnectionUuid: home.connectionUuid },
        });
        const seq = await db.daemonSessionTurn.count({ where: { sessionUuid: session.uuid } }) + 1;
        return db.daemonSessionTurn.create({ data: {
          sessionUuid: session.uuid, seq, trigger: "mentioned", status: "completed",
          startedAt: new Date(now - startedAgo), endedAt: new Date(now - startedAgo + 1000), ...data,
        } });
      };
      const comment = (about: Item, ago: number, authorUuid = agent.actorUuid) => db.comment.create({ data: {
        companyUuid: w.companyUuid, targetType: about.type, targetUuid: about.uuid, content: "Done.", authorType: "agent", authorUuid, createdAt: new Date(now - ago),
      } });
      /** The message came 30 minutes ago. */
      const mentioned = async (about: Item) => { await mention(about); await sentAgo(0, 30 * MINUTE); };
      const own = async () => (await wakes()).filter((wake) => wake.wakeContext !== null).length;

      it("ends the message when a run that started after it commented on the task", async () => {
        const task = await ideaTask();
        await mentioned(task);
        await run(`task:${task.uuid}`, 20 * MINUTE);
        await comment(task, 10 * MINUTE);
        await missed.runMissedWakePass();
        expect(await states()).toEqual(["mentioned:settled"]);
        await back();
        expect(await own()).toBe(0);
      });

      it("counts a run in the conversation of the idea, and one from a terminal", async () => {
        const task = await ideaTask();
        await mentioned(task);
        await run(ideaUuid, 20 * MINUTE, { trigger: "cli_session" });
        await comment(task, 10 * MINUTE);
        await missed.runMissedWakePass();
        expect(await states()).toEqual(["mentioned:settled"]);
      });

      it("counts an activity of the agent like a comment", async () => {
        const task = await newTask();
        await mentioned(task);
        await run(task.uuid, 20 * MINUTE);
        await db.activity.create({ data: {
          companyUuid: w.companyUuid, projectUuid: w.projectUuid, targetType: "task", targetUuid: task.uuid,
          actorType: "agent", actorUuid: agent.actorUuid, action: "status_changed", createdAt: new Date(now - 10 * MINUTE),
        } });
        await missed.runMissedWakePass();
        expect(await states()).toEqual(["mentioned:settled"]);
      });

      it("wakes after a comment from a run that had started before the message", async () => {
        const task = await ideaTask();
        await mentioned(task);
        await run(`task:${task.uuid}`, 40 * MINUTE, { endedAt: null, status: "running" });
        await comment(task, 10 * MINUTE);
        await back();
        expect(await states()).toEqual(["mentioned:sent"]);
        expect(await own()).toBe(1);
      });

      it("wakes after a comment from a run that had started before the message, also while an older message on another task waits", async () => {
        const older = await ideaTask("Older");
        const task = await ideaTask();
        await mention(older);
        await mention(task);
        await sentAgo(0, HOUR);
        await sentAgo(1, 30 * MINUTE);
        await run(`task:${task.uuid}`, 40 * MINUTE, { endedAt: null, status: "running" });
        await comment(task, 10 * MINUTE);
        await missed.runMissedWakePass();
        expect(await states()).toEqual(["mentioned:waiting", "mentioned:waiting"]);
      });

      it.each([
        ["the comment is older than the message", async (task: Item) => { await run(`task:${task.uuid}`, 20 * MINUTE); await comment(task, 35 * MINUTE); }],
        ["the run started after the comment", async (task: Item) => { await comment(task, 20 * MINUTE); await run(`task:${task.uuid}`, 10 * MINUTE); }],
        ["no run of the agent is known", async (task: Item) => { await comment(task, 10 * MINUTE); }],
        ["the run was in the conversation of another task", async (task: Item) => { await run(`task:${(await ideaTask("Other")).uuid}`, 20 * MINUTE); await comment(task, 10 * MINUTE); }],
        ["the comment is on another task", async (task: Item) => { await run(`task:${task.uuid}`, 20 * MINUTE); await comment(await ideaTask("Other"), 10 * MINUTE); }],
        ["another agent commented", async (task: Item) => {
          await run(`task:${task.uuid}`, 20 * MINUTE);
          await comment(task, 10 * MINUTE, (await w.newAgent("Sage", ["developer_agent"])).actorUuid);
        }],
      ])("wakes when %s", async (_name, arrange) => {
        const task = await ideaTask();
        await mentioned(task);
        await arrange(task);
        await back();
        expect(await states()).toEqual(["mentioned:sent"]);
        expect(await own()).toBe(1);
      });
    });
  });

  describe("no wake", () => {
    it("for a message older than 7 days", async () => {
      const [old, young] = [await newTask("Old"), await newTask("Young")];
      await mention(old);
      await mention(young);
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await back(home, new Date(now + 7 * DAY - 90_000));
      expect(await states()).toEqual(["mentioned:expired", "mentioned:sent"]);
      expect((await wakes()).map((wake) => wake.about)).toEqual([young.uuid]);
      expect((await kept())[0].endedAt).toEqual(new Date(now + 7 * DAY - 90_000));
    });

    it("for a request for an independent review", async () => {
      const task = await newTask();
      await notifications.create({ ...base(task), ...person(), action: "mentioned", message: "review this", sessionAnchorHint: `review:task:${task.uuid}` });
      expect(await db.notification.count({ where: { entityUuid: task.uuid, isReviewRequest: true } })).toBe(1);
      expect(await kept()).toEqual([]);
      await back();
      expect(await wakes()).toEqual([]);
    });

    it("for an assignment whose task isn't `assigned` any more when it is delivered", async () => {
      const task = await newTask();
      await notifications.createNotificationInCommit(
        { ...base(task), ...person(), action: "task_assigned", message: "Build it" },
        (write) => db.$transaction((tx) => write(tx as never, { notificationUuid: null, mayWake: false })),
      );
      expect(await db.notification.count({ where: { entityUuid: task.uuid, action: "task_assigned" } })).toBe(1);
      expect(await kept()).toEqual([]);
      await back();
      expect(await wakes()).toEqual([]);
    });

    it("for the assignment of a blocked task", async () => {
      const task = await newTask();
      await blocks.setTaskBlock(w.person, task.uuid, { reason: "Waiting for the files" });
      await assign(task);
      expect(await kept()).toEqual([]);
      await back();
      expect(await wakes()).toEqual([]);
    });

    it("for an agent that has lost access to the project, until it has it again", async () => {
      const task = await newTask();
      await mention(task);
      const membership = { companyUuid: w.companyUuid, projectUuid: w.projectUuid, userUuid: w.person.actorUuid };
      // Another admin, so that the agent's owner isn't taken for the one who administers a project without admins.
      await db.projectMember.create({ data: { ...membership, userUuid: w.outsider.actorUuid, role: "admin" } });
      await db.projectMember.deleteMany({ where: membership });
      await back();
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["mentioned:waiting"]);

      await db.projectMember.create({ data: { ...membership, role: "viewer" } });
      await missed.runMissedWakePass();
      expect(await wakes()).toHaveLength(1);
    });

    it("for an agent that no daemon has ever run", async () => {
      const task = await newTask();
      await db.daemonConnection.deleteMany({ where: { agentUuid: agent.actorUuid } });
      await mention(task);
      expect(await db.notification.count({ where: { entityUuid: task.uuid } })).toBe(1);
      expect(await kept()).toEqual([]);
    });

    it.each(["human_instruction", "start_development", "yolo_requested", "swarm_requested", "swarm_run_completed"])("for %s, which a person repeats or which stores its own run", async (action) => {
      await notifications.create({ ...base(idea()), ...person(), action, message: "go", instructionText: "go" });
      expect(await db.notification.count({ where: { entityUuid: ideaUuid, action } })).toBe(1);
      expect(await kept()).toEqual([]);
    });

    it("for a fixed project folder that can never match a connection", async () => {
      const task = await newTask();
      await notifications.create({
        ...base(task), ...person(), action: "mentioned", message: "in the project folder",
        resolvedCwdAgentUuid: agent.actorUuid, resolvedCwdSource: "project_fixed", resolvedCwdHost: "lake",
        resolvedRuntimeCwd: "relative/path", resolvedCwdAvailability: "invalid",
      });
      expect(await kept()).toEqual([]);
    });

    it("keeps nothing for a proposal message to an agent that is online in two folders", async () => {
      await setOnline(home);
      await folder("/other", { online: true });
      const proposalUuid = (await db.proposal.create({ data: {
        companyUuid: w.companyUuid, projectUuid: w.projectUuid, title: "Plan", inputType: "idea", inputUuids: [ideaUuid],
        createdByUuid: agent.actorUuid, createdByType: "agent", status: "approved",
      } })).uuid;
      await activity({ type: "proposal", uuid: proposalUuid, title: "Plan" }, "approved");
      expect(await db.notification.count({ where: { entityUuid: proposalUuid } })).toBe(1);
      expect(await wakes()).toEqual([]);
      expect(await kept()).toEqual([]);
    });

    it("keeps nothing for a message that woke the agent", async () => {
      const task = await newTask();
      await setOnline(home);
      await mention(task);
      await assign(task);
      expect(await wakes()).toHaveLength(2);
      expect(await kept()).toEqual([]);
      await missed.runMissedWakePass();
      expect(await wakes()).toHaveLength(2);
    });

    describe("while the assignment's own delivery still holds it", () => {
      /** The server stops before the listener has handled the assignment: only the stored delivery is left. */
      async function assignWithoutListener(task: Item) {
        const emit = bus.eventBus.emit.bind(bus.eventBus);
        const spy = vi.spyOn(bus.eventBus, "emit").mockImplementation((event, ...args) =>
          (event === "activity" && (args[0] as { durableAssignment?: boolean }).durableAssignment ? false : emit(event, ...args)));
        await tasks.claimTaskWithAssignmentActivity({
          companyUuid: w.companyUuid, taskUuid: task.uuid, assigneeType: "agent", assigneeUuid: agent.actorUuid,
        }, { actorType: "user", actorUuid: w.person.actorUuid, value: {} });
        spy.mockRestore();
      }
      const due = () => db.taskAssignmentDelivery.updateMany({ where: { deliveredAt: null }, data: { nextAttemptAt: new Date(now - MINUTE) } });

      it("the recovery keeps its own event for an offline agent, and sends one wake when it is back", async () => {
        const task = await newTask();
        await assignWithoutListener(task);
        await listener.recoverTaskAssignments();
        expect(await db.notification.count({ where: { entityUuid: task.uuid, action: "task_assigned" } })).toBe(1);
        expect(await kept()).toEqual([]);

        await setOnline(home);
        await due();
        await listener.recoverTaskAssignments();
        await missed.runMissedWakePass();
        expect(await wakes()).toMatchObject([{ trigger: "task_assigned", about: task.uuid, missed: [] }]);
      });

      it("a task that is no longer only assigned gets its notification, and nothing is kept", async () => {
        const task = await newTask();
        await assignWithoutListener(task);
        await db.task.update({ where: { uuid: task.uuid }, data: { status: "in_progress" } });
        await listener.recoverTaskAssignments();
        expect(await db.notification.count({ where: { entityUuid: task.uuid, action: "task_assigned" } })).toBe(1);
        expect(await kept()).toEqual([]);
        await back();
        expect(await wakes()).toEqual([]);
      });
    });
  });

  it("stores the notification also when the message can't be kept", async () => {
    const task = await newTask();
    state.db = new Proxy(db, { get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== "missedWake") return typeof value === "function" ? value.bind(target) : value;
      return new Proxy(value, { get: (delegate, method) => method === "createMany"
        ? () => Promise.reject(new Error("the database refused")) : Reflect.get(delegate, method, delegate) });
    } });
    const stored = await notifications.createReturningTurn({ ...base(task), ...person(), action: "mentioned", message: "Look" });
    expect(stored).toMatchObject({ turn: null });
    state.db = db;
    expect(await db.notification.count({ where: { entityUuid: task.uuid } })).toBe(1);
    expect(await kept()).toEqual([]);
  });

  describe("no message is delivered twice", () => {
    it("two passes at the same time send one wake", async () => {
      for (let round = 0; round < (overlaps ? 15 : 3); round++) {
        const task = await newTask(`Round ${round}`);
        await mention(task, "first");
        await mention(task, "second");
        await setOnline(home);
        await Promise.all([missed.runMissedWakePass(), missed.runMissedWakePass(), missed.runMissedWakePass()]);
        const mine = (await wakes()).filter((wake) => wake.about === task.uuid);
        expect(mine.map((wake) => wake.missed.length)).toEqual([2]);
        expect((await kept()).filter((row) => row.itemUuid === task.uuid).map((row) => [row.state, row.turnUuid])).toEqual([["sent", mine[0].uuid], ["sent", mine[0].uuid]]);
        await setOnline(home, false);
      }
    });

    it("a pass that is still running isn't started again by the scheduler", async () => {
      const task = await newTask();
      await mention(task);
      await setOnline(home);
      // Each pass starts by expiring old messages: one call per pass.
      let passes = 0;
      state.db = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "$executeRaw") return typeof value === "function" ? value.bind(target) : value;
        return (text: TemplateStringsArray, ...values: unknown[]) => {
          if (values.includes("expired")) passes += 1;
          return db.$executeRaw(text, ...values);
        };
      } });
      await Promise.all([missed.pollMissedWakes(), missed.pollMissedWakes()]);
      expect(passes).toBe(1);
      expect((await wakes()).map((wake) => wake.about)).toEqual([task.uuid]);
      await missed.pollMissedWakes();
      expect(passes).toBe(2);
      expect(await wakes()).toHaveLength(1);
    });

    it("a server that stops before the commit sends the wake on the next pass", async () => {
      const task = await newTask();
      await mention(task, "first");
      await mention(task, "second");
      await setOnline(home);
      // The transaction of the wake runs to its end and is never committed.
      const seen = { turns: -1, sent: -1 };
      state.db = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "$transaction") return typeof value === "function" ? value.bind(target) : value;
        return (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => db.$transaction(async (tx) => {
          await run(tx);
          seen.turns = await tx.daemonSessionTurn.count({ where: { session: { companyUuid: w.companyUuid } } });
          seen.sent = await tx.missedWake.count({ where: { companyUuid: w.companyUuid, state: "sent" } });
          throw new Error("the server stopped");
        });
      } });
      try {
        await missed.runMissedWakePass();
      } finally {
        state.db = db;
      }
      expect(seen).toEqual({ turns: 1, sent: 2 });
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["mentioned:waiting", "mentioned:waiting"]);

      await missed.runMissedWakePass();
      expect((await wakes()).map((wake) => wake.missed.length)).toEqual([2]);
      expect(await states()).toEqual(["mentioned:sent", "mentioned:sent"]);
    });

    it("a server that stops after the commit leaves a stored turn, which the daemon fetches, and sends nothing again", async () => {
      const task = await newTask();
      await mention(task);
      await setOnline(home);
      const channel = `notification:agent:${agent.actorUuid}`;
      const stop = () => { throw new Error("the server stopped"); };
      bus.eventBus.on(channel, stop);
      try {
        await missed.runMissedWakePass();
      } finally {
        bus.eventBus.off(channel, stop);
      }
      expect(await states()).toEqual(["mentioned:sent"]);
      const [wake, ...more] = await wakes();
      expect(more).toEqual([]);
      const fetched = await sessions.getPendingTurnsForConnection({
        companyUuid: w.companyUuid, agentUuid: agent.actorUuid, connectionUuid: home.connectionUuid, wakeRecoveryProtocol: 1,
      });
      expect(fetched).toMatchObject([{ turnUuid: wake.uuid, runtimeCwd: "/home", wakeContext: { notification: { entityUuid: task.uuid, missed: [{ action: "mentioned" }] } } }]);

      await missed.runMissedWakePass();
      expect(await wakes()).toHaveLength(1);
    });

    it("one wake that fails doesn't hold up the wake for another task", async () => {
      const [broken, fine] = [await newTask("Broken"), await newTask("Fine")];
      await mention(broken);
      await mention(fine);
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await setOnline(home);
      let failed = 0;
      state.db = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "$transaction" || failed) return typeof value === "function" ? value.bind(target) : value;
        return () => { failed += 1; return Promise.reject(new Error("the database refused")); };
      } });
      try {
        await missed.runMissedWakePass();
      } finally {
        state.db = db;
      }
      expect(failed).toBe(1);
      expect((await wakes()).map((wake) => wake.about)).toEqual([fine.uuid]);
      expect(await states()).toEqual(["mentioned:waiting", "mentioned:sent"]);
    });

    // The pass's write waits for the row that another transaction holds. Once that one has ended the message, the
    // pass must see it: a count of changed rows taken from an earlier read would say that both were still waiting.
    it.runIf(overlaps).each(["settled", "sent"])("a message that another pass has %s while this one waited for its row is not sent again", async (ended) => {
      const task = await newTask();
      await mention(task, "first");
      await mention(task, "second");
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      await setOnline(home);
      const [first] = await kept();
      const holds = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const other = db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "uuid" FROM "MissedWake" WHERE "uuid" = ${first.uuid} FOR UPDATE`;
        holds.resolve();
        await release.promise;
        await tx.missedWake.update({ where: { uuid: first.uuid }, data: { state: ended, endedAt: new Date() } });
      }, { timeout: 20_000 });
      await holds.promise;
      const pass = missed.runMissedWakePass();
      await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(1), { timeout: 8_000, interval: 10 });
      release.resolve();
      await Promise.all([other, pass]);

      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual([`mentioned:${ended}`, "mentioned:waiting"]);
      await missed.runMissedWakePass();
      expect((await wakes()).map((wake) => wake.missed.map((one) => one.message))).toEqual([['person mentioned you: "@Ari second"']]);
    });

    it.runIf(overlaps)("a message that another pass has sent while the settle step waited for its row stays sent", async () => {
      const task = await newTask();
      await mention(task);
      await db.task.update({ where: { uuid: task.uuid }, data: { status: "done" } });
      const [row] = await kept();
      const holds = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const other = db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "uuid" FROM "MissedWake" WHERE "uuid" = ${row.uuid} FOR UPDATE`;
        holds.resolve();
        await release.promise;
        await tx.missedWake.update({ where: { uuid: row.uuid }, data: { state: "sent", endedAt: new Date(now - MINUTE) } });
      }, { timeout: 20_000 });
      await holds.promise;
      const pass = missed.runMissedWakePass();
      await vi.waitFor(async () => expect(await countLockWaits(db, APP)).toBe(1), { timeout: 8_000, interval: 10 });
      release.resolve();
      await Promise.all([other, pass]);
      expect(await kept()).toMatchObject([{ state: "sent", endedAt: new Date(now - MINUTE) }]);
    });

    it("a message that was settled between the plan and the write is not sent, and the rest goes out on the next pass", async () => {
      const task = await newTask();
      await mention(task, "first");
      await mention(task, "second");
      await setOnline(home);
      let done = false;
      state.db = new Proxy(db, { get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "$transaction" || done) return typeof value === "function" ? value.bind(target) : value;
        return async (run: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
          done = true;
          const [first] = await kept();
          await db.missedWake.update({ where: { uuid: first.uuid }, data: { state: "settled" } });
          return db.$transaction(run);
        };
      } });
      try {
        await missed.runMissedWakePass();
      } finally {
        state.db = db;
      }
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["mentioned:settled", "mentioned:waiting"]);
      await missed.runMissedWakePass();
      expect((await wakes()).map((wake) => wake.missed.map((one) => one.message))).toEqual([['person mentioned you: "@Ari second"']]);
    });
  });

  describe("what is published after the commit", () => {
    it("the ping for the connection and the live event of the notification with its turn", async () => {
      const task = await newTask();
      await mention(task);
      const events: { channel: string; event: Record<string, unknown> }[] = [];
      const channels = [bus.controlEventName(home.connectionUuid), `notification:agent:${agent.actorUuid}`];
      const listeners = channels.map((channel) => (event: Record<string, unknown>) => { events.push({ channel, event }); });
      channels.forEach((channel, index) => bus.eventBus.on(channel, listeners[index]));
      try {
        await back();
      } finally {
        channels.forEach((channel, index) => bus.eventBus.off(channel, listeners[index]));
      }
      const [wake] = await wakes();
      const [row] = await kept();
      expect(events).toMatchObject([
        { channel: channels[0], event: { command: "deliver_turn", turnUuid: wake.uuid, runtimeCwd: "/home" } },
        { channel: channels[1], event: {
          type: "new_notification", notificationUuid: row.notificationUuid, turnUuid: wake.uuid, action: "mentioned",
          entityType: "task", entityUuid: task.uuid, targetConnectionUuid: home.connectionUuid, runtimeCwd: "/home", suppressWake: false,
          wakeContext: { notification: { uuid: row.notificationUuid, missed: [{ action: "mentioned" }] } },
        } },
      ]);
      // A client that looks the message up among the unread ones finds it: the event is no recovery-only one.
      expect(events[1].event).not.toHaveProperty("wakeRecoveryOnly");
      expect(await db.notification.findUniqueOrThrow({ where: { uuid: row.notificationUuid } })).toMatchObject({ readAt: null });
    });

    // The OpenClaw plugin starts a run for the ping and another one for the event, so it gets one of the two.
    describe("to a connection of OpenClaw, one of the two", () => {
      let claw: Folder;
      const published = async (run: () => Promise<unknown>) => {
        const seen: string[] = [];
        const channels = { ping: bus.controlEventName(claw.connectionUuid), event: `notification:agent:${agent.actorUuid}` };
        const listeners = Object.entries(channels).map(([name, channel]) => [channel, (event: { type: string }) => {
          if (name === "ping" || event.type === "new_notification") seen.push(name);
        }] as const);
        listeners.forEach(([channel, listener]) => bus.eventBus.on(channel, listener));
        try {
          await run();
        } finally {
          listeners.forEach(([channel, listener]) => bus.eventBus.off(channel, listener));
        }
        return seen;
      };
      /** Newer messages to the agent that it hasn't read, about something else. They wake nobody and aren't kept. */
      const newerUnread = async (count: number) => {
        const other = await newTask("Other");
        await db.notification.createMany({ data: Array.from({ length: count }, (_, index) => ({
          ...base(other), ...person(), action: "comment_added", message: `Note ${index}`, createdAt: new Date(now + MINUTE + index),
        })) });
      };
      beforeEach(async () => {
        await db.daemonConnection.delete({ where: { uuid: home.connectionUuid } });
        claw = await folder("/claw", { clientType: "openclaw" });
      });

      it("the event while the message is unread, so that the plugin finds it and uses the message's own prompt", async () => {
        await mention(await newTask());
        await newerUnread(49);
        expect(await published(() => back(claw))).toEqual(["event"]);
        expect(await wakes()).toHaveLength(1);
      });

      it("the ping when the message was read in the meantime", async () => {
        await mention(await newTask());
        await db.notification.updateMany({ where: { recipientUuid: agent.actorUuid }, data: { readAt: new Date() } });
        expect(await published(() => back(claw))).toEqual(["ping"]);
        expect(await wakes()).toHaveLength(1);
      });

      it("the ping when the message is unread but older than the 50 newest unread ones, which is all the plugin reads", async () => {
        await mention(await newTask());
        await newerUnread(50);
        expect(await published(() => back(claw))).toEqual(["ping"]);
        expect(await wakes()).toHaveLength(1);
      });

      it("both to a connection of Hermes, which starts one run for the two", async () => {
        await mention(await newTask());
        await db.daemonConnection.delete({ where: { uuid: claw.connectionUuid } });
        claw = await folder("/hermes", { clientType: "hermes" });
        expect(await published(() => back(claw))).toEqual(["ping", "event"]);
      });
    });
  });

  describe("at the plan limit and in an open terminal", () => {
    const limit = (resetsAt: Date, kind = "daemon") => db.agentPlanLimitSample.create({ data: {
      companyUuid: w.companyUuid, agentUuid: agent.actorUuid, credentialKey: `Ari:${kind}`, credentialKind: kind, source: kind === "daemon" ? "claude_code" : kind,
      window: "five_hour", usedPercent: 100, resetsAt, status: "rejected", observedAt: new Date(now - MINUTE),
    } });

    it("wakes the agent 2 minutes after the reset, not before", async () => {
      const task = await newTask();
      await mention(task);
      const resetsAt = new Date(now + HOUR);
      await limit(resetsAt);
      await back();
      await missed.runMissedWakePass(resetsAt);
      await missed.runMissedWakePass(new Date(resetsAt.getTime() + 2 * MINUTE - 1));
      expect(await wakes()).toEqual([]);
      expect(await states()).toEqual(["mentioned:waiting"]);
      await missed.runMissedWakePass(new Date(resetsAt.getTime() + 2 * MINUTE));
      expect(await wakes()).toHaveLength(1);
    });

    it("doesn't wait for the limit of another client of the agent", async () => {
      const task = await newTask();
      await mention(task);
      await limit(new Date(now + HOUR), "codex");
      await back();
      expect(await wakes()).toHaveLength(1);
    });

    it("leaves a conversation that is open in a terminal alone until it is closed", async () => {
      const [open, free] = [await newTask("Open"), await newTask("Free")];
      await mention(open);
      await mention(free);
      await sentAgo(0, 2 * MINUTE);
      await sentAgo(1, MINUTE);
      const session = await db.daemonSession.create({ data: {
        companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId: open.uuid, originConnectionUuid: home.connectionUuid,
        cliLeaseHolder: "terminal-1", cliLeaseExpiresAt: new Date(now + HOUR),
      } });
      await back();
      expect((await wakes()).map((wake) => wake.about)).toEqual([free.uuid]);
      expect(await states()).toEqual(["mentioned:waiting", "mentioned:sent"]);

      await db.daemonSession.update({ where: { uuid: session.uuid }, data: { cliLeaseHolder: null, cliLeaseExpiresAt: null } });
      await missed.runMissedWakePass();
      expect((await wakes()).map((wake) => wake.about)).toEqual([free.uuid, open.uuid]);
    });

    it("counts a lease that has run out as closed", async () => {
      const task = await newTask();
      await mention(task);
      await db.daemonSession.create({ data: {
        companyUuid: w.companyUuid, agentUuid: agent.actorUuid, sessionId: task.uuid, originConnectionUuid: home.connectionUuid,
        cliLeaseHolder: "terminal-1", cliLeaseExpiresAt: new Date(now - MINUTE),
      } });
      await back();
      expect(await wakes()).toHaveLength(1);
    });
  });
});
