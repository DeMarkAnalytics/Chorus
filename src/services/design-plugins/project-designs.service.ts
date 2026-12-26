import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { LINK_SELECT, type LinkRow } from "./link-row";
import { toLinkDto, type DesignLinkDto } from "./link.service";
import { requireDesignPermission } from "./permissions";
import { getDesignProvider } from "./registry";
import { snapshotSummariesFor } from "./snapshot.service";

const log = logger.child({ module: "design-plugins" });

/** The Designs tab of the Documents page lists at most this many links, the newest. */
export const PROJECT_DESIGNS_LIMIT = 500;

export interface ProjectDesign {
  link: DesignLinkDto;
  providerName: string;
  /** Set for a link that belongs to a proposal and a document: it is listed under the proposal and names the document. */
  alsoOnDocument: { uuid: string; title: string } | null;
}

export interface ProjectDesignGroup {
  type: "proposal" | "document";
  uuid: string;
  title: string;
  designs: ProjectDesign[];
}

export interface ProjectDesigns {
  /** The group with the newest link first; inside a group, the newest link first. */
  groups: ProjectDesignGroup[];
  /** Every link of the project, also when the list stops at the limit. */
  total: number;
}

// The same checks as listing them: design read first, then viewer access to the project.
async function requireProjectDesignRead(auth: AuthContext, projectUuid: string) {
  requireDesignPermission(auth, "read");
  await requireProjectAccess(auth, projectUuid, "viewer");
  return { companyUuid: auth.companyUuid, projectUuid };
}

/** How many design links the project has, on proposals and on documents. */
export async function countProjectDesigns(auth: AuthContext, projectUuid: string): Promise<number> {
  const where = await requireProjectDesignRead(auth, projectUuid);
  return prisma.designLink.count({ where });
}

/**
 * Every design link of the project for the Designs tab, grouped by its proposal, otherwise by its document.
 * `listLinks({ projectUuid })` is not used: it sorts oldest first and stops at 500, so a large project would lose its newest designs.
 */
export async function listProjectDesigns(auth: AuthContext, projectUuid: string): Promise<ProjectDesigns> {
  const where = await requireProjectDesignRead(auth, projectUuid);
  const [rows, total] = await Promise.all([
    prisma.designLink.findMany({ where, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }], take: PROJECT_DESIGNS_LIMIT, select: LINK_SELECT }),
    prisma.designLink.count({ where }),
  ]);

  const uuidsOf = (key: "proposalUuid" | "documentUuid") => [...new Set(rows.map((row) => row[key]).filter((uuid): uuid is string => !!uuid))];
  const titleSelect = { uuid: true, title: true } as const;
  const [proposals, documents, { latest, pinned }] = await Promise.all([
    prisma.proposal.findMany({ where: { ...where, uuid: { in: uuidsOf("proposalUuid") } }, select: titleSelect }),
    prisma.document.findMany({ where: { ...where, uuid: { in: uuidsOf("documentUuid") } }, select: titleSelect }),
    snapshotSummariesFor(rows.map((row) => row.uuid)),
  ]);
  const proposalTitles = new Map(proposals.map((proposal) => [proposal.uuid, proposal.title]));
  const documentTitles = new Map(documents.map((document) => [document.uuid, document.title]));

  const groups = new Map<string, ProjectDesignGroup>();
  const lost: string[] = [];
  const add = (row: LinkRow, type: ProjectDesignGroup["type"], uuid: string, title: string, alsoOnDocument: ProjectDesign["alsoOnDocument"]) => {
    const key = `${type}:${uuid}`;
    // Rows arrive newest first, so a group is created by its newest link and the groups keep that order.
    const group = groups.get(key) ?? { type, uuid, title, designs: [] };
    groups.set(key, group);
    group.designs.push({
      link: toLinkDto(row, latest.get(row.uuid), pinned.get(row.uuid)),
      providerName: getDesignProvider(row.providerId)?.displayName ?? row.providerId,
      alsoOnDocument,
    });
  };
  for (const row of rows) {
    const documentTitle = row.documentUuid ? documentTitles.get(row.documentUuid) : undefined;
    const proposalTitle = row.proposalUuid ? proposalTitles.get(row.proposalUuid) : undefined;
    if (row.proposalUuid && proposalTitle !== undefined) {
      add(row, "proposal", row.proposalUuid, proposalTitle, row.documentUuid && documentTitle !== undefined ? { uuid: row.documentUuid, title: documentTitle } : null);
    } else if (!row.proposalUuid && row.documentUuid && documentTitle !== undefined) {
      add(row, "document", row.documentUuid, documentTitle, null);
    } else {
      lost.push(row.uuid);
    }
  }
  // Deleting a proposal or a document deletes its links, so this should not happen.
  if (lost.length) log.warn({ projectUuid, linkUuids: lost }, "Design links whose proposal or document no longer exists were left out of the project's list");

  return { groups: [...groups.values()], total: Math.max(total, rows.length) };
}
