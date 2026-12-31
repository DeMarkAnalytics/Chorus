// In a file of its own without services: other modules use it while they load, and an import cycle would leave it undefined.
import type { Prisma } from "@/generated/prisma/client";

/** What `workOf` in finished-work.ts needs of a record. */
export const workInclude = {
  repository: { select: { repo: true, hostId: true, idea: { select: { uuid: true, projectUuid: true, status: true, elaborationStatus: true } } } },
  tasks: {
    orderBy: [{ task: { createdAt: "asc" } }, { taskUuid: "asc" }],
    select: { task: { select: {
      uuid: true, title: true, status: true, projectUuid: true, ideaUuid: true, proposalUuid: true, assigneeType: true, assigneeUuid: true,
    } } },
  },
} satisfies Prisma.IdeaBranchInclude;
