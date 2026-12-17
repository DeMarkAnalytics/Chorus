import type { AtJob } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api-handler";
import { AtTimeError, resolveAtTime, type AtTimeInput, type ResolvedAtTime } from "@/lib/at-time";
import { prisma } from "@/lib/prisma";
import { lockProjectAccess } from "@/services/project-access-preview.service";
import { ProjectNotFoundError, requireProjectAccess } from "@/services/project-access.service";
import {
  actorAuth,
  badRequest,
  lockSchedule,
  lockScheduleCompany,
  requireScheduleWriteAccess,
  scheduleListScope,
  validateScheduleAssignee,
  validateTemplate,
  type ScheduleActor,
  type ScheduleTemplate,
  type ScheduleTransaction,
} from "@/services/schedule.service";
import type { AuthContext } from "@/types/auth";

export type AtJobActor = ScheduleActor;
export type AtJobTemplate = ScheduleTemplate;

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

type AtJobTransaction = ScheduleTransaction;

export const AT_JOB_STATE = { pending: "pending", missed: "missed" } as const;
export type AtJobState = (typeof AT_JOB_STATE)[keyof typeof AT_JOB_STATE];

const STATE_FILTERS = {
  pending: { state: AT_JOB_STATE.pending, enabled: true },
  paused: { state: AT_JOB_STATE.pending, enabled: false },
  missed: { state: AT_JOB_STATE.missed },
} as const;

export type AtJobStateFilter = keyof typeof STATE_FILTERS;
export interface AtJobListFilter {
  projectUuid?: string;
  state?: AtJobStateFilter;
}

function atJobNotFound() {
  return new ApiError("NOT_FOUND", "At job not found", 404);
}

/** The route-facing form of resolveAtTime: its failures become 400s with a `reason`. */
export function resolveAtTimeForApi(input: Omit<AtTimeInput, "now">): ResolvedAtTime {
  try {
    return resolveAtTime(input);
  } catch (error) {
    if (error instanceof AtTimeError) throw badRequest(error.reason, error.message);
    throw error;
  }
}

/** Preview for REST and MCP: the same resolution create and update store, without saving. */
export function resolveAtJobTime(
  _companyUuid: string,
  _actor: AtJobActor,
  input: AtJobTimeInput & { timezone: string },
): ResolvedAtTime {
  return resolveAtTimeForApi({ when: input.when, local: input.local, timezone: input.timezone });
}

function validateName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw badRequest("name", "At job name is required");
  return trimmed;
}

/** Runs a project-access check, hiding a project the caller cannot see behind the job's own 404. */
async function hidingProject<T>(check: () => Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    if (error instanceof ProjectNotFoundError) throw atJobNotFound();
    throw error;
  }
}

export async function createAtJob(companyUuid: string, actor: AtJobActor, input: CreateAtJobInput) {
  const auth = await actorAuth(companyUuid, actor);
  const name = validateName(input.name);
  const template = validateTemplate(input.template);
  const resolved = resolveAtTimeForApi({ when: input.when, local: input.local, timezone: input.timezone });
  return prisma.$transaction(async (tx) => {
    await lockScheduleCompany(tx, companyUuid);
    await lockProjectAccess(tx, companyUuid, input.projectUuid);
    await requireScheduleWriteAccess(auth, actor, input.projectUuid, tx);
    await validateScheduleAssignee(companyUuid, input.projectUuid, input.assigneeUuid, tx);
    const atJob = await tx.atJob.create({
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
    return { atJob, resolved };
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
  await hidingProject(() => requireProjectAccess(auth, atJob.projectUuid, "viewer"));
  return atJob;
}

async function atJobListScope(
  companyUuid: string,
  actor: AtJobActor,
  { projectUuid, state }: AtJobListFilter,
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
  filter: AtJobListFilter = {},
): Promise<AtJob[]> {
  const where = await atJobListScope(companyUuid, actor, filter);
  return prisma.atJob.findMany({ where, orderBy: [{ runAt: "asc" }, { uuid: "asc" }] });
}

export async function listAtJobPage(
  companyUuid: string,
  actor: AtJobActor,
  { skip, take, ...filter }: AtJobListFilter & { skip: number; take: number },
) {
  const where = await atJobListScope(companyUuid, actor, filter);
  const [atJobs, total] = await Promise.all([
    prisma.atJob.findMany({ where, orderBy: [{ runAt: "asc" }, { uuid: "asc" }], skip, take }),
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
    await hidingProject(async () => {
      await lockProjectAccess(tx, companyUuid, atJob.projectUuid);
      await requireScheduleWriteAccess(auth, actor, atJob.projectUuid, tx);
    });
    return mutate(tx, atJob, auth);
  });
}

function requirePausable(current: AtJob) {
  if (current.state === AT_JOB_STATE.missed) {
    throw badRequest("state", "A missed at job cannot be paused or resumed; run it late, dismiss it or change its time");
  }
}

export async function updateAtJob(companyUuid: string, actor: AtJobActor, uuid: string, input: UpdateAtJobInput) {
  const retime = input.when !== undefined || input.local !== undefined;
  return withAtJobMutation(companyUuid, actor, uuid, async (tx, current) => {
    if (input.timezone !== undefined && input.timezone.trim() !== current.timezone && !retime) {
      throw badRequest("timezone", "Changing the time zone requires a new run time");
    }
    const name = input.name === undefined ? undefined : validateName(input.name);
    const template = input.template === undefined ? undefined : validateTemplate(input.template);
    const assigneeUuid = input.assigneeUuid ?? current.assigneeUuid;
    if (input.enabled !== undefined && input.enabled !== current.enabled && !retime) requirePausable(current);
    const resolved = retime
      ? resolveAtTimeForApi({ when: input.when, local: input.local, timezone: input.timezone ?? current.timezone })
      : null;
    await validateScheduleAssignee(companyUuid, current.projectUuid, assigneeUuid, tx);
    const atJob = await tx.atJob.update({
      where: { uuid, companyUuid },
      data: {
        name, template, assigneeUuid, enabled: input.enabled,
        ...(resolved && { runAt: resolved.instant, timezone: resolved.timezone, state: AT_JOB_STATE.pending, lastError: null }),
      },
    });
    return { atJob, resolved };
  });
}

export function deleteAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx) => tx.atJob.delete({ where: { uuid, companyUuid } }));
}

function setEnabled(companyUuid: string, actor: AtJobActor, uuid: string, enabled: boolean) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx, current) => {
    requirePausable(current);
    return tx.atJob.update({ where: { uuid, companyUuid }, data: { enabled } });
  });
}

export const pauseAtJob = (companyUuid: string, actor: AtJobActor, uuid: string) => setEnabled(companyUuid, actor, uuid, false);
export const resumeAtJob = (companyUuid: string, actor: AtJobActor, uuid: string) => setEnabled(companyUuid, actor, uuid, true);

export function dismissAtJob(companyUuid: string, actor: AtJobActor, uuid: string) {
  return withAtJobMutation(companyUuid, actor, uuid, (tx, current) => {
    if (current.state !== AT_JOB_STATE.missed) throw badRequest("state", "Only a missed at job can be dismissed; delete a pending one instead");
    return tx.atJob.delete({ where: { uuid, companyUuid } });
  });
}
