// The items approval requests sit on, and whether a request there can still be answered.

import { prisma } from "@/lib/prisma";
import type { ApprovalTargetType } from "@/types/approval-request";

export interface ApprovalTarget {
  projectUuid: string;
  title: string;
  /** Why a request here cannot be answered now; null while it can. */
  unavailable: "closed" | "deploy" | null;
}

export interface ApprovalTargetRef {
  targetType: string;
  targetUuid: string;
}

type TargetClient = Pick<typeof prisma, "idea" | "proposal" | "task" | "document">;

export const approvalTargetKey = (ref: ApprovalTargetRef) => `${ref.targetType}:${ref.targetUuid}`;

/** The given requests that are open on an item that can still be answered. */
export async function answerableRequestUuids(companyUuid: string, uuids: string[]): Promise<Set<string>> {
  if (uuids.length === 0) return new Set();
  const open = await prisma.approvalRequest.findMany({
    where: { companyUuid, uuid: { in: uuids }, status: "open" },
    select: { uuid: true, targetType: true, targetUuid: true },
  });
  const targets = await loadApprovalTargets(companyUuid, open);
  return new Set(open.filter((r) => targets.get(approvalTargetKey(r))?.unavailable === null).map((r) => r.uuid));
}

/** Batched: at most one query per target type. A deleted item is missing from the result. */
export async function loadApprovalTargets(
  companyUuid: string,
  refs: ApprovalTargetRef[],
  db: TargetClient = prisma,
): Promise<Map<string, ApprovalTarget>> {
  const where = (type: ApprovalTargetType) => ({
    companyUuid, uuid: { in: [...new Set(refs.filter((r) => r.targetType === type).map((r) => r.targetUuid))] },
  });
  const wants = (type: ApprovalTargetType) => refs.some((r) => r.targetType === type);
  const select = { uuid: true, projectUuid: true, title: true } as const;
  const [ideas, proposals, tasks, documents] = await Promise.all([
    wants("idea") ? db.idea.findMany({ where: where("idea"), select: { ...select, status: true } }) : [],
    wants("proposal") ? db.proposal.findMany({ where: where("proposal"), select: { ...select, status: true } }) : [],
    wants("task") ? db.task.findMany({ where: where("task"), select: { ...select, status: true, isDeploy: true } }) : [],
    wants("document") ? db.document.findMany({ where: where("document"), select }) : [],
  ]);
  const targets = new Map<string, ApprovalTarget>();
  const add = (
    type: ApprovalTargetType,
    row: { uuid: string; projectUuid: string; title: string; status?: string; isDeploy?: boolean },
  ) => targets.set(`${type}:${row.uuid}`, {
    projectUuid: row.projectUuid,
    title: row.title,
    unavailable: row.status === "closed" ? "closed" : row.isDeploy ? "deploy" : null,
  });
  for (const row of ideas) add("idea", row);
  for (const row of proposals) add("proposal", row);
  for (const row of tasks) add("task", row);
  for (const row of documents) add("document", row);
  return targets;
}
