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
  ProjectNotFoundError,
  requireProjectAccess,
} from "@/services/project-access.service";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { AssigneeAccessError, assertAssigneeProjectAccess } from "@/services/task.service";
import type { AuthContext } from "@/types/auth";

export interface ScheduleActor {
  type: "user" | "agent";
  uuid: string;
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
  const [agent] = await tx.$queryRaw<{ roles: string[]; permissions: string[] }[]>`
    SELECT roles, permissions FROM "Agent"
    WHERE uuid = ${assigneeUuid} AND "companyUuid" = ${companyUuid}
    FOR SHARE
  `;
  if (!agent || !computeEffectivePermissions(agent.roles, agent.permissions).has("task:write")) {
    throw badRequest("Schedule assignee must be an agent in this company with task:write permission");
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
    await requireProjectAccess(auth, input.projectUuid, "editor", tx);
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

export async function getSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  const auth = await actorAuth(companyUuid, actor);
  const schedule = await findSchedule(companyUuid, uuid);
  try {
    await requireProjectAccess(auth, schedule.projectUuid, "viewer");
  } catch (error) {
    if (error instanceof ProjectNotFoundError) throw scheduleNotFound();
    throw error;
  }
  return schedule;
}

export async function listSchedules(
  companyUuid: string,
  actor: ScheduleActor,
  { projectUuid }: { projectUuid?: string } = {},
) {
  const auth = await actorAuth(companyUuid, actor);
  if (projectUuid !== undefined) await requireProjectAccess(auth, projectUuid, "viewer");
  const projects = projectUuid === undefined ? await accessibleProjectUuids(auth) : [projectUuid];
  return prisma.schedule.findMany({
    where: { companyUuid, projectUuid: { in: projects } },
    orderBy: [{ name: "asc" }, { uuid: "asc" }],
  });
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
  mutate: (tx: ScheduleTransaction, current: Awaited<ReturnType<typeof findSchedule>>) => Promise<T>,
): Promise<T> {
  const auth = await actorAuth(companyUuid, actor);
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockSchedule(tx, uuid);
    const schedule = await findSchedule(companyUuid, uuid, tx);
    try {
      await lockProjectAccess(tx, companyUuid, schedule.projectUuid);
      await requireProjectAccess(auth, schedule.projectUuid, "editor", tx);
    } catch (error) {
      if (error instanceof ProjectNotFoundError) throw scheduleNotFound();
      throw error;
    }
    return mutate(tx, schedule);
  });
}

export async function updateSchedule(
  companyUuid: string,
  actor: ScheduleActor,
  uuid: string,
  input: UpdateScheduleInput,
) {
  return withScheduleMutation(companyUuid, actor, uuid, async (tx, current) => {
    const name = input.name === undefined ? undefined : validateName(input.name);
    const template = input.template === undefined ? undefined : validateTemplate(input.template);
    const assigneeUuid = input.assigneeUuid ?? current.assigneeUuid;
    const cron = input.cron?.trim() ?? current.cron;
    const timezone = input.timezone?.trim() ?? current.timezone;
    const enabled = input.enabled ?? current.enabled;
    await validateScheduleAssignee(companyUuid, current.projectUuid, assigneeUuid, tx);
    const data = { name, template, assigneeUuid, cron, timezone, enabled };
    if (cron === current.cron && timezone === current.timezone && enabled === current.enabled) {
      return tx.schedule.update({ where: { uuid, companyUuid }, data });
    }
    const [nextRunAt] = upcomingRuns(cron, timezone, new Date(), 1);
    return tx.schedule.update({
      where: { uuid, companyUuid },
      data: { ...data, nextRunAt: enabled ? nextRunAt : null },
    });
  });
}

export function deleteSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return withScheduleMutation(companyUuid, actor, uuid, (tx) =>
    tx.schedule.delete({ where: { uuid, companyUuid } }),
  );
}

export function pauseSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return withScheduleMutation(companyUuid, actor, uuid, (tx) =>
    tx.schedule.update({ where: { uuid, companyUuid }, data: { enabled: false, nextRunAt: null } }),
  );
}

export function resumeSchedule(companyUuid: string, actor: ScheduleActor, uuid: string) {
  return updateSchedule(companyUuid, actor, uuid, { enabled: true });
}

export async function listRuns(companyUuid: string, actor: ScheduleActor, uuid: string) {
  await getSchedule(companyUuid, actor, uuid);
  return prisma.scheduleRun.findMany({
    where: { companyUuid, scheduleUuid: uuid },
    orderBy: [...newestRuns],
    take: MAX_RUNS,
  });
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
