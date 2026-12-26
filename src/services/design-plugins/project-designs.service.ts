import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { LINK_SELECT } from "./link-row";
import { toLinkDtos, type DesignLinkDto } from "./link.service";
import { requireDesignPermission } from "./permissions";
import { getDesignProvider } from "./registry";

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
  /** The project has more links than the limit, so the groups hold only the newest. */
  newestOnly: boolean;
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
 * The result holds proposal and document titles. Only the Documents page reads it, for a signed-in person who can open the project;
 * an API or an agent tool on top of it would have to check proposal and document read permission too.
 */
export async function listProjectDesigns(auth: AuthContext, projectUuid: string): Promise<ProjectDesigns> {
  const where = await requireProjectDesignRead(auth, projectUuid);
  const rows = await prisma.designLink.findMany({ where, orderBy: [{ createdAt: "desc" }, { uuid: "desc" }], take: PROJECT_DESIGNS_LIMIT, select: LINK_SELECT });

  // Titles are looked up in the same company and project, so a link can never show the title of something outside them.
  const titlesWhere = (key: "proposalUuid" | "documentUuid") => {
    const uuids = [...new Set(rows.map((row) => row[key]).filter((uuid): uuid is string => !!uuid))];
    return uuids.length ? { ...where, uuid: { in: uuids } } : null;
  };
  const [proposalsWhere, documentsWhere] = [titlesWhere("proposalUuid"), titlesWhere("documentUuid")];
  const titleSelect = { uuid: true, title: true } as const;
  const [links, proposals, documents, counted] = await Promise.all([
    toLinkDtos(rows),
    proposalsWhere ? prisma.proposal.findMany({ where: proposalsWhere, select: titleSelect }) : [],
    documentsWhere ? prisma.document.findMany({ where: documentsWhere, select: titleSelect }) : [],
    // Fewer rows than the limit are every link there is; only a full list needs the count.
    rows.length < PROJECT_DESIGNS_LIMIT ? rows.length : prisma.designLink.count({ where }),
  ]);
  const proposalsByUuid = new Map(proposals.map((proposal) => [proposal.uuid, proposal]));
  const documentsByUuid = new Map(documents.map((document) => [document.uuid, document]));

  const groups = new Map<string, ProjectDesignGroup>();
  const lost: string[] = [];
  rows.forEach((row, index) => {
    const document = row.documentUuid ? documentsByUuid.get(row.documentUuid) : undefined;
    // A link of a proposal is listed under that proposal only, never under its document instead.
    const type = row.proposalUuid ? "proposal" : "document";
    const owner = row.proposalUuid ? proposalsByUuid.get(row.proposalUuid) : document;
    if (!owner) {
      lost.push(row.uuid);
      return;
    }
    const key = `${type}:${owner.uuid}`;
    // Rows arrive newest first, so a group is created by its newest link and the groups keep that order.
    const group = groups.get(key) ?? { type, uuid: owner.uuid, title: owner.title, designs: [] };
    groups.set(key, group);
    group.designs.push({
      link: links[index],
      providerName: getDesignProvider(row.providerId)?.displayName ?? row.providerId,
      alsoOnDocument: type === "proposal" && document ? document : null,
    });
  });
  // Deleting a proposal or a document deletes its links, so this should not happen.
  if (lost.length) log.warn({ projectUuid, linkUuids: lost }, "Design links whose proposal or document no longer exists were left out of the project's list");

  return { groups: [...groups.values()], total: Math.max(counted, rows.length), newestOnly: counted > rows.length };
}
