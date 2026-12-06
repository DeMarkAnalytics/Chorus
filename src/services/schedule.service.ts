import type { Schedule } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import {
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
  normalizeAcceptanceCriteria,
  type AcceptanceCriteriaItemInput,
} from "@/lib/acceptance-criteria";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import { isValidCron, isValidTimezone, nextRuns } from "@/lib/cron";
import { prisma } from "@/lib/prisma";
import {
  accessibleProjectUuids,
  computeProjectAccess,
  ProjectNotFoundError,
  requireProjectAccess,
  requireProjectOperation,
} from "@/services/project-access.service";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { getUserAccountState } from "@/services/local-user.service";
import { AssigneeAccessError, assertAssigneeProjectAccess } from "@/services/task.service";
import type { AuthContext } from "@/types/auth";

export interface ScheduleActor {
  type: "user" | "agent";
  uuid: string;
  requireManagement?: boolean;
}

export interface ScheduleTemplate {
  title: string;
  description?: string | null;
  priority?: "low" | "medium" | "high";
  storyPoints?: number | null;
  acceptanceCriteriaItems: AcceptanceCriteriaItemInput[];
}

export interface CreateScheduleInput {
  projectUuid: string;
  name: string;
  cron: string;
  timezone: string;
  assigneeUuid: string;
  enabled?: boolean;
  template: ScheduleTemplate;
}

export type UpdateScheduleInput = Partial<Omit<CreateScheduleInput, "projectUuid">>;

type ScheduleTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

const MAX_RUNS = 500;
const RUN_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const newestRuns = [{ startedAt: "desc" }, { scheduledFor: "desc" }] as const;

function badRequest(message: string): ApiError {
  return new ApiError("BAD_REQUEST", message);
}

async function actorAuth(companyUuid: string, actor: ScheduleActor): Promise<AuthContext> {
  const auth = { companyUuid, type: actor.type, actorUuid: actor.uuid };
  if (actor.type === "user") return auth;

  const agent = await prisma.agent.findFirst({
    where: { uuid: actor.uuid, companyUuid },
    select: { ownerUuid: true },
  });
  if (!agent) throw new ApiError("FORBIDDEN", "Schedule actor must be an agent in this company", 403);
  return { ...auth, ownerUuid: agent.ownerUuid ?? undefined };
}

export async function validateScheduleAssignee(
  companyUuid: string,
  projectUuid: string,
  assigneeUuid: string,
  tx: ScheduleTransaction,
) {
  // Hold the assignee row through commit so deletion or permission changes serialize with the save.
  const [agent] = await tx.$queryRaw<{ roles: string[]; permissions: string[]; ownerUuid: string | null }[]>`
    SELECT roles, permissions, "ownerUuid" FROM "Agent"
    WHERE uuid = ${assigneeUuid} AND "companyUuid" = ${companyUuid}
    FOR SHARE
  `;
  if (!agent || !computeEffectivePermissions(agent.roles, agent.permissions).has("task:write")) {
    throw badRequest("Schedule assignee must be an agent in this company with task:write permission");
  }
  if (agent.ownerUuid) {
    const owner = await getUserAccountState(companyUuid, agent.ownerUuid, tx);
    if (!owner || owner.deletedAt || owner.status !== "active" ||
        (owner.authType === "local" && (!owner.company.localAuthEnabled || owner.company.oidcEnabled))) {
      throw badRequest("Schedule assignee's owner is not eligible");
    }
  }
  try {
    await assertAssigneeProjectAccess(companyUuid, { type: "agent", uuid: assigneeUuid }, projectUuid, tx);
  } catch (error) {
    if (!(error instanceof AssigneeAccessError)) throw error;
    throw badRequest("Schedule assignee must have editor access to the project");
  }
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw badRequest("Schedule name is required");
  return trimmed;
}

function validateTemplate(template: ScheduleTemplate) {
  const title = template.title.trim();
  if (!title) throw badRequest("Scheduled task title is required");
  const acceptanceCriteriaItems = normalizeAcceptanceCriteria(template.acceptanceCriteriaItems);
  if (!acceptanceCriteriaItems.length) throw badRequest(ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE);
  const { storyPoints } = template;
  if (storyPoints != null && (!Number.isFinite(storyPoints) || storyPoints < 0 || storyPoints > 1000)) {
    throw badRequest("Scheduled task story points must be between 0 and 1000 agent hours");
  }
  return { ...template, title, acceptanceCriteriaItems: acceptanceCriteriaItems.map((item) => ({ ...item })) };
}

export function previewNextRuns(
  _companyUuid: string,
  _actor: ScheduleActor,
  cron: string,
  timezone: string,
  from = new Date(),
): Date[] {
  return upcomingRuns(cron, timezone.trim(), from, 3);
}

function upcomingRuns(cron: string, timezone: string, from: Date, count: number): Date[] {
  if (!isValidCron(cron)) throw badRequest("Schedule requires a valid five-field cron expression");
  if (!isValidTimezone(timezone)) throw badRequest("Schedule requires a valid IANA time zone");
  const runs = nextRuns(cron, timezone, from, count);
  if (!runs.length) throw badRequest("Schedule cron expression has no future run");
  return runs;
}

function requireScheduleWriteAccess(
  auth: AuthContext,
  actor: ScheduleActor,
  projectUuid: string,
  tx: ScheduleTransaction,
) {
  return actor.requireManagement
    ? requireProjectOperation(auth, projectUuid, "manage_project", tx)
    : requireProjectAccess(auth, projectUuid, "editor", tx);
}

export async function createSchedule(companyUuid: string, actor: ScheduleActor, input: CreateScheduleInput) {
  const auth = await actorAuth(companyUuid, actor);
  const name = validateName(input.name);
  const template = validateTemplate(input.template);
  const cron = input.cron.trim();
  const timezone = input.timezone.trim();
  const enabled = input.enabled ?? true;
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockProjectAccess(tx, companyUuid, input.projectUuid);
    await requireScheduleWriteAccess(auth, actor, input.projectUuid, tx);
    await validateScheduleAssignee(companyUuid, input.projectUuid, input.assigneeUuid, tx);
    const [nextRunAt] = upcomingRuns(cron, timezone, new Date(), 1);
    return tx.schedule.create({
      data: {
        companyUuid,
        projectUuid: input.projectUuid,
        assigneeUuid: input.assigneeUuid,
        name,
        template,
        cron,
        timezone,
        enabled,
        nextRunAt: enabled ? nextRunAt : null,
        createdByType: actor.type,
        createdByUuid: actor.uuid,
      },
    });
  });
}

async function findSchedule(
  companyUuid: string,
  uuid: string,
  db: Pick<ScheduleTransaction, "schedule"> = prisma,
) {
  const schedule = await db.schedule.findFirst({ where: { uuid, companyUuid } });
  if (!schedule) throw scheduleNotFound();
  return schedule;
}

function scheduleNotFound() {
  return new ApiError("NOT_FOUND", "Schedule not found", 404);
}

export async function visibleScheduleTaskUuids(
  auth: AuthContext,
  taskUuids: string[],
  sourceProjects: string[],
  db: ScheduleTransaction = prisma,
) {
  if (taskUuids.length === 0) return new Set<string>();
  const tasks = await db.task.findMany({
    where: { companyUuid: auth.companyUuid, uuid: { in: taskUuids } },
    select: { uuid: true, projectUuid: true },
  });
  const visible = new Set(sourceProjects);
  const destinations = new Set(tasks.map(({ projectUuid }) => projectUuid).filter((uuid) => !visible.has(uuid)));
  await Promise.all([...destinations].map(async (uuid) => {
    if ((await computeProjectAccess(auth, uuid, db)).level !== "none") visible.add(uuid);
  }));
  return new Set(tasks.filter((task) => visible.has(task.projectUuid)).map((task) => task.uuid));
}

async function presentSchedules(auth: AuthContext, schedules: Schedule[], db?: ScheduleTransaction) {
  const taskUuids = schedules.flatMap(({ lastTaskUuid }) => lastTaskUuid ? [lastTaskUuid] : []);
  const visible = await visibleScheduleTaskUuids(auth, taskUuids, schedules.map(({ projectUuid }) => projectUuid), db);
  return schedules.map((schedule) => schedule.lastTaskUuid && !visible.has(schedule.lastTaskUuid)
    ? { ...schedule, lastTaskUuid: null }
    : schedule);
}

async function presentSchedule(auth: AuthContext, schedule: Schedule, db?: ScheduleTransaction) {
  const [response] = await presentSchedules(auth, [schedule], db);
  return response;
}

async function findVisibleSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  const auth = await actorAuth(companyUuid, actor);
  const schedule = await findSchedule(companyUuid, uuid);
  try {
    await requireProjectAccess(auth, schedule.projectUuid, "viewer");
  } catch (error) {
    if (error instanceof ProjectNotFoundError) throw scheduleNotFound();
    throw error;
  }
  return { auth, schedule };
}

export async function getSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  const { auth, schedule } = await findVisibleSchedule(companyUuid, actor, uuid);
  return presentSchedule(auth, schedule);
}

async function scheduleListScope(companyUuid: string, actor: ScheduleActor, projectUuid?: string) {
  const auth = await actorAuth(companyUuid, actor);
  if (projectUuid !== undefined) await requireProjectAccess(auth, projectUuid, "viewer");
  const projects = projectUuid === undefined ? await accessibleProjectUuids(auth) : [projectUuid];
  return { auth, where: { companyUuid, projectUuid: { in: projects } } };
}

const scheduleListOrder = [{ name: "asc" }, { uuid: "asc" }] as const;

export async function listSchedules(
  companyUuid: string,
  actor: ScheduleActor,
  { projectUuid }: { projectUuid?: string } = {},
) {
  const { auth, where } = await scheduleListScope(companyUuid, actor, projectUuid);
  const schedules = await prisma.schedule.findMany({ where, orderBy: [...scheduleListOrder] });
  return presentSchedules(auth, schedules);
}

export async function listSchedulePage(
  companyUuid: string,
  actor: ScheduleActor,
  { projectUuid, skip, take }: { projectUuid?: string; skip: number; take: number },
) {
  const { auth, where } = await scheduleListScope(companyUuid, actor, projectUuid);
  const [schedules, total] = await Promise.all([
    prisma.schedule.findMany({ where, orderBy: [...scheduleListOrder], skip, take }),
    prisma.schedule.count({ where }),
  ]);
  return { schedules: await presentSchedules(auth, schedules), total };
}

// Share this lock with the tick runner when mutating a schedule or recording a run.
export async function lockSchedule(tx: ScheduleTransaction, uuid: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${uuid}))`;
}

// Company deletion locks the company before its Prisma-managed cascades.
export async function lockScheduleCompany(tx: ScheduleTransaction, companyUuid: string) {
  await tx.$queryRaw`SELECT uuid FROM "Company" WHERE uuid = ${companyUuid} FOR KEY SHARE`;
}

export async function withScheduleMutation<T>(
  companyUuid: string,
  actor: ScheduleActor,
  uuid: string,
  mutate: (tx: ScheduleTransaction, current: Schedule, auth: AuthContext) => Promise<T>,
): Promise<T> {
  const auth = await actorAuth(companyUuid, actor);
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockSchedule(tx, uuid);
    const schedule = await findSchedule(companyUuid, uuid, tx);
    try {
      await lockProjectAccess(tx, companyUuid, schedule.projectUuid);
      await requireScheduleWriteAccess(auth, actor, schedule.projectUuid, tx);
    } catch (error) {
      if (error instanceof ProjectNotFoundError) throw scheduleNotFound();
      throw error;
    }
    return mutate(tx, schedule, auth);
  });
}

export async function updateSchedule(
  companyUuid: string,
  actor: ScheduleActor,
  uuid: string,
  input: UpdateScheduleInput,
) {
  return withScheduleMutation(companyUuid, actor, uuid, async (tx, current, auth) => {
    const name = input.name === undefined ? undefined : validateName(input.name);
    const template = input.template === undefined ? undefined : validateTemplate(input.template);
    const assigneeUuid = input.assigneeUuid ?? current.assigneeUuid;
    const cron = input.cron?.trim() ?? current.cron;
    const timezone = input.timezone?.trim() ?? current.timezone;
    const enabled = input.enabled ?? current.enabled;
    await validateScheduleAssignee(companyUuid, current.projectUuid, assigneeUuid, tx);
    const data = { name, template, assigneeUuid, cron, timezone, enabled };
    if (cron === current.cron && timezone === current.timezone && enabled === current.enabled) {
      return presentSchedule(auth, await tx.schedule.update({ where: { uuid, companyUuid }, data }), tx);
    }
    const [nextRunAt] = upcomingRuns(cron, timezone, new Date(), 1);
    return presentSchedule(auth, await tx.schedule.update({
      where: { uuid, companyUuid },
      data: { ...data, nextRunAt: enabled ? nextRunAt : null },
    }), tx);
  });
}

export function deleteSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return withScheduleMutation(companyUuid, actor, uuid, async (tx, _current, auth) =>
    presentSchedule(auth, await tx.schedule.delete({ where: { uuid, companyUuid } }), tx),
  );
}

export function pauseSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return withScheduleMutation(companyUuid, actor, uuid, async (tx, _current, auth) =>
    presentSchedule(auth, await tx.schedule.update({ where: { uuid, companyUuid }, data: { enabled: false, nextRunAt: null } }), tx),
  );
}

export function resumeSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return updateSchedule(companyUuid, actor, uuid, { enabled: true });
}

export async function listRuns(companyUuid: string, actor: ScheduleActor, uuid: string) {
  const { auth, schedule } = await findVisibleSchedule(companyUuid, actor, uuid);
  const runs = await prisma.scheduleRun.findMany({
    where: { companyUuid, scheduleUuid: uuid },
    orderBy: [...newestRuns],
    take: MAX_RUNS,
  });
  const visible = await visibleScheduleTaskUuids(auth, runs.flatMap(({ taskUuid }) => taskUuid ? [taskUuid] : []), [schedule.projectUuid]);
  return runs.map((run) => run.taskUuid && !visible.has(run.taskUuid)
    ? { ...run, taskUuid: null }
    : run);
}

export function pruneRuns(
  companyUuid: string,
  scheduleUuid: string,
  now = new Date(),
  db: Pick<ScheduleTransaction, "$executeRaw"> = prisma,
): Promise<number> {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_MS);
  return db.$executeRaw`
    DELETE FROM "ScheduleRun"
    WHERE "companyUuid" = ${companyUuid} AND "scheduleUuid" = ${scheduleUuid}
      AND ("startedAt" < ${cutoff} OR "uuid" IN (
        SELECT "uuid" FROM "ScheduleRun"
        WHERE "companyUuid" = ${companyUuid} AND "scheduleUuid" = ${scheduleUuid}
        ORDER BY "startedAt" DESC, "scheduledFor" DESC OFFSET ${MAX_RUNS}
      ))
  `;
}
