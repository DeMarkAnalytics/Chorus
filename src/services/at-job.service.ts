import type { AtJob } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { AtTimeError, resolveAtTime, type AtTimeInput, type ResolvedAtTime } from "@/lib/at-time";
import { prisma } from "@/lib/prisma";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { ProjectNotFoundError, requireProjectAccess } from "@/services/project-access.service";
import {
  actorAuth,
  lockSchedule,
  lockScheduleCompany,
  requireScheduleWriteAccess,
  scheduleListScope,
  validateScheduleAssignee,
  validateTemplate,
  type ScheduleActor,
  type ScheduleTemplate,
} from "@/services/schedule.service";
import type { AuthContext } from "@/types/auth";

export type AtJobActor = ScheduleActor;
export type AtJobTemplate = ScheduleTemplate;
export type AtJobStateFilter = "pending" | "paused" | "missed";

/** Exactly one of `when` (phrase) and `local` (ISO date-time) sets the run time. */
export interface AtJobTimeInput {
  when?: string;
  local?: string;
}

export interface CreateAtJobInput extends AtJobTimeInput {
  projectUuid: string;
  name: string;
  timezone: string;
  assigneeUuid: string;
  enabled?: boolean;
  template: AtJobTemplate;
}

/** Changing `timezone` needs a new run time; a new run time re-arms a missed job to pending. */
export type UpdateAtJobInput = Partial<Omit<CreateAtJobInput, "projectUuid">>;

type AtJobTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

const STATE_FILTERS = {
  pending: { state: "pending", enabled: true },
  paused: { state: "pending", enabled: false },
  missed: { state: "missed" },
} as const;
const listOrder = [{ runAt: "asc" }, { uuid: "asc" }] as const;

function badRequest(reason: string, message: string): ApiError {
  return new ApiError("BAD_REQUEST", message, 400, { reason });
}

function atJobNotFound() {
  return new ApiError("NOT_FOUND", "At job not found", 404);
}

/** The route-facing form of resolveAtTime: its failures become 400s with a `reason`. */
export function resolveAtTimeForApi(input: AtTimeInput): ResolvedAtTime {
  try {
    return resolveAtTime(input);
  } catch (error) {
    if (error instanceof AtTimeError) throw badRequest(error.reason, error.message);
    throw error;
  }
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw badRequest("name", "At job name is required");
  return trimmed;
}

const hasTime = ({ when, local }: AtJobTimeInput) => when !== undefined || local !== undefined;

// resolveAtTime rejects both-or-neither of `when` and `local`.
function resolveInput({ when, local }: AtJobTimeInput, timezone: string): ResolvedAtTime {
  return resolveAtTimeForApi({ when, local, timezone } as AtTimeInput);
}

export async function createAtJob(companyUuid: string, actor: AtJobActor, input: CreateAtJobInput) {
  const auth = await actorAuth(companyUuid, actor);
  const name = validateName(input.name);
  const template = validateTemplate(input.template);
  const resolved = resolveInput(input, input.timezone);
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockProjectAccess(tx, companyUuid, input.projectUuid);
    await requireScheduleWriteAccess(auth, actor, input.projectUuid, tx);
    await validateScheduleAssignee(companyUuid, input.projectUuid, input.assigneeUuid, tx);
    return tx.atJob.create({
      data: {
        companyUuid,
        projectUuid: input.projectUuid,
        assigneeUuid: input.assigneeUuid,
        name,
        template,
        runAt: resolved.instant,
        timezone: resolved.timezone,
        enabled: input.enabled ?? true,
        createdByType: actor.type,
        createdByUuid: actor.uuid,
      },
    });
  });
}

async function findAtJob(companyUuid: string, uuid: string, db: Pick<AtJobTransaction, "atJob"> = prisma) {
  const atJob = await db.atJob.findFirst({ where: { uuid, companyUuid } });
  if (!atJob) throw atJobNotFound();
  return atJob;
}

export async function getAtJob(companyUuid: string, actor: AtJobActor, uuid: string): Promise<AtJob> {
  const auth = await actorAuth(companyUuid, actor);
  const atJob = await findAtJob(companyUuid, uuid);
  try {
    await requireProjectAccess(auth, atJob.projectUuid, "viewer");
  } catch (error) {
    if (error instanceof ProjectNotFoundError) throw atJobNotFound();
    throw error;
  }
  return atJob;
}

async function atJobListScope(
  companyUuid: string,
  actor: AtJobActor,
  { projectUuid, state }: { projectUuid?: string; state?: AtJobStateFilter },
) {
  if (state !== undefined && !Object.hasOwn(STATE_FILTERS, state)) {
    throw badRequest("state", "At job state must be pending, paused or missed");
  }
  const { where } = await scheduleListScope(companyUuid, actor, projectUuid);
  return state === undefined ? where : { ...where, ...STATE_FILTERS[state] };
}

export async function listAtJobs(
  companyUuid: string,
  actor: AtJobActor,
  filter: { projectUuid?: string; state?: AtJobStateFilter } = {},
): Promise<AtJob[]> {
  const where = await atJobListScope(companyUuid, actor, filter);
  return prisma.atJob.findMany({ where, orderBy: [...listOrder] });
}

export async function listAtJobPage(
  companyUuid: string,
  actor: AtJobActor,
  { skip, take, ...filter }: { projectUuid?: string; state?: AtJobStateFilter; skip: number; take: number },
) {
  const where = await atJobListScope(companyUuid, actor, filter);
  const [atJobs, total] = await Promise.all([
    prisma.atJob.findMany({ where, orderBy: [...listOrder], skip, take }),
    prisma.atJob.count({ where }),
  ]);
  return { atJobs, total };
}

// Shares the per-uuid advisory lock with the runner, so edits serialize with a tick or a run-now.
export async function withAtJobMutation<T>(
  companyUuid: string,
  actor: AtJobActor,
  uuid: string,
  mutate: (tx: AtJobTransaction, current: AtJob, auth: AuthContext) => Promise<T>,
): Promise<T> {
  const auth = await actorAuth(companyUuid, actor);
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockSchedule(tx, uuid);
    const atJob = await findAtJob(companyUuid, uuid, tx);
    try {
      await lockProjectAccess(tx, companyUuid, atJob.projectUuid);
      await requireScheduleWriteAccess(auth, actor, atJob.projectUuid, tx);
    } catch (error) {
      if (error instanceof ProjectNotFoundError) throw atJobNotFound();
      throw error;
    }
    return mutate(tx, atJob, auth);
  });
}

function requirePausable(current: AtJob) {
  if (current.state === "missed") {
    throw badRequest("state", "A missed at job cannot be paused or resumed; run it late, dismiss it or change its time");
  }
}

export async function updateAtJob(companyUuid: string, actor: AtJobActor, uuid: string, input: UpdateAtJobInput) {
  const retime = hasTime(input);
  if (input.timezone !== undefined && !retime) {
    throw badRequest("timezone", "Changing the time zone requires a new run time");
  }
  return withAtJobMutation(companyUuid, actor, uuid, async (tx, current) => {
    const name = input.name === undefined ? undefined : validateName(input.name);
    const template = input.template === undefined ? undefined : validateTemplate(input.template);
    const assigneeUuid = input.assigneeUuid ?? current.assigneeUuid;
    if (input.enabled !== undefined && input.enabled !== current.enabled && !retime) requirePausable(current);
    await validateScheduleAssignee(companyUuid, current.projectUuid, assigneeUuid, tx);
    const data = { name, template, assigneeUuid, enabled: input.enabled };
    if (!retime) return tx.atJob.update({ where: { uuid, companyUuid }, data });
    const resolved = resolveInput(input, input.timezone ?? current.timezone);
    return tx.atJob.update({
      where: { uuid, companyUuid },
      data: { ...data, runAt: resolved.instant, timezone: resolved.timezone, state: "pending", lastError: null },
    });
  });
}

export function deleteAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx) => tx.atJob.delete({ where: { uuid, companyUuid } }));
}

export function pauseAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx, current) => {
    requirePausable(current);
    return tx.atJob.update({ where: { uuid, companyUuid }, data: { enabled: false } });
  });
}

export function resumeAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx, current) => {
    requirePausable(current);
    return tx.atJob.update({ where: { uuid, companyUuid }, data: { enabled: true } });
  });
}

export function dismissAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx, current) => {
    if (current.state !== "missed") throw badRequest("state", "Only a missed at job can be dismissed; delete a pending one instead");
    return tx.atJob.delete({ where: { uuid, companyUuid } });
  });
}
