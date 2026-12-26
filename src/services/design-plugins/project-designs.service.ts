import type { Prisma } from "@/generated/prisma/client";
import logger from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { LINK_SELECT } from "./link-row";
import { toLinkDtos, type DesignLinkDto } from "./link.service";
import { requireDesignPermission } from "./permissions";
import { getDesignProvider } from "./registry";

const log = logger.child({ module: "design-plugins" });

/** The Documents page uses at most this many links, the newest. */
export const PROJECT_DESIGNS_LIMIT = 500;

export interface ProjectDesign {
  link: DesignLinkDto;
  providerName: string;
  /** Set for a link that belongs to a proposal and a document: it is listed under the proposal and names the document. */
  alsoOnDocument: { uuid: string; title: string } | null;
}

/** A proposal or a document that has designs. A link of a proposal and a document belongs to the proposal. */
interface ProjectDesignOwner {
  type: "proposal" | "document";
  uuid: string;
  title: string;
}

export interface ProjectDesignGroup extends ProjectDesignOwner {
  designs: ProjectDesign[];
}

export interface ProjectDesignSource extends ProjectDesignOwner {
  /** Its designs among the links the page uses. */
  count: number;
  /** When its newest design was linked. */
  newestAt: string;
}

interface ProjectDesignTotals {
  /** Every link of the project, also when the page stops at the limit. */
  total: number;
  /** The project has more links than the limit, so the page holds only the newest. */
  newestOnly: boolean;
}

export interface ProjectDesigns extends ProjectDesignTotals {
  /** The group with the newest link first; inside a group, the newest link first. */
  groups: ProjectDesignGroup[];
}

export interface ProjectDesignSources extends ProjectDesignTotals {
  /** One entry for each group of `listProjectDesigns`, in the same order. */
  sources: ProjectDesignSource[];
}

// The same checks as listing them: design read first, then viewer access to the project.
async function requireProjectDesignRead(auth: AuthContext, projectUuid: string) {
  requireDesignPermission(auth, "read");
  await requireProjectAccess(auth, projectUuid, "viewer");
  return { companyUuid: auth.companyUuid, projectUuid };
}

type Scope = Awaited<ReturnType<typeof requireProjectDesignRead>>;
type OwnedRow = { uuid: string; proposalUuid: string | null; documentUuid: string | null };

// Both lists read the same links: the newest, with `uuid` to order links of the same moment.
// `listLinks({ projectUuid })` is not used: it sorts oldest first and stops at 500, so a large project would lose its newest designs.
const NEWEST_LINKS = { orderBy: [{ createdAt: "desc" }, { uuid: "desc" }], take: PROJECT_DESIGNS_LIMIT } satisfies Prisma.DesignLinkFindManyArgs;

/**
 * Puts the newest links, as read with NEWEST_LINKS, under their proposal, otherwise under their document, and counts every link.
 * Shared by both lists, so each card of the page has its group and both show the same numbers.
 */
async function groupNewestLinks<Row extends OwnedRow>(where: Scope, rows: Row[]) {
  // Titles are looked up in the same company and project, so a link can never show the title of something outside them.
  const titlesWhere = (key: "proposalUuid" | "documentUuid") => {
    const uuids = [...new Set(rows.map((row) => row[key]).filter((uuid): uuid is string => !!uuid))];
    return uuids.length ? { ...where, uuid: { in: uuids } } : null;
  };
  const [proposalsWhere, documentsWhere] = [titlesWhere("proposalUuid"), titlesWhere("documentUuid")];
  const titleSelect = { uuid: true, title: true } as const;
  const [proposals, documents, counted] = await Promise.all([
    proposalsWhere ? prisma.proposal.findMany({ where: proposalsWhere, select: titleSelect }) : [],
    documentsWhere ? prisma.document.findMany({ where: documentsWhere, select: titleSelect }) : [],
    // Fewer rows than the limit are every link there is; only a full list needs the count.
    rows.length < PROJECT_DESIGNS_LIMIT ? rows.length : prisma.designLink.count({ where }),
  ]);
  const proposalsByUuid = new Map(proposals.map((proposal) => [proposal.uuid, proposal]));
  const documentsByUuid = new Map(documents.map((document) => [document.uuid, document]));

  const groups = new Map<string, ProjectDesignOwner & { links: { row: Row; alsoOnDocument: ProjectDesign["alsoOnDocument"] }[] }>();
  const lost: string[] = [];
  for (const row of rows) {
    const document = row.documentUuid ? documentsByUuid.get(row.documentUuid) : undefined;
    // A link of a proposal is listed under that proposal only, never under its document instead.
    const type = row.proposalUuid ? "proposal" : "document";
    const owner = row.proposalUuid ? proposalsByUuid.get(row.proposalUuid) : document;
    if (!owner) {
      lost.push(row.uuid);
      continue;
    }
    const key = `${type}:${owner.uuid}`;
    // Rows arrive newest first, so a group is created by its newest link and the groups keep that order.
    const group = groups.get(key) ?? { type, uuid: owner.uuid, title: owner.title, links: [] };
    groups.set(key, group);
    group.links.push({ row, alsoOnDocument: type === "proposal" && document ? document : null });
  }
  // Deleting a proposal or a document deletes its links, so this should not happen.
  if (lost.length) log.warn({ projectUuid: where.projectUuid, linkUuids: lost }, "Design links whose proposal or document no longer exists were left out of the project's list");

  return { groups: [...groups.values()], total: Math.max(counted, rows.length), newestOnly: counted > rows.length };
}

/**
 * The newest design links of the project (at most `PROJECT_DESIGNS_LIMIT`) for the "Design" filter of the Documents page, grouped by its proposal, otherwise by its document.
 * The result holds proposal and document titles. Only the Documents page reads it, for a signed-in person who can open the project;
 * an API or an agent tool on top of it would have to check proposal and document read permission too.
 */
export async function listProjectDesigns(auth: AuthContext, projectUuid: string): Promise<ProjectDesigns> {
  const where = await requireProjectDesignRead(auth, projectUuid);
  const rows = await prisma.designLink.findMany({ where, ...NEWEST_LINKS, select: LINK_SELECT });
  const [links, { groups, ...totals }] = await Promise.all([toLinkDtos(rows), groupNewestLinks(where, rows)]);
  const linksByUuid = new Map(links.map((link) => [link.uuid, link]));
  return {
    groups: groups.map(({ links: grouped, ...owner }) => ({
      ...owner,
      designs: grouped.map(({ row, alsoOnDocument }) => ({
        link: linksByUuid.get(row.uuid)!,
        providerName: getDesignProvider(row.providerId)?.displayName ?? row.providerId,
        alsoOnDocument,
      })),
    })),
    ...totals,
  };
}

/**
 * The proposals and documents of the project that have designs, for the other filters of the Documents page: one entry for
 * each group of `listProjectDesigns`, in the same order, with the same numbers. It reads no snapshots. The same caution about titles applies.
 */
export async function listProjectDesignSources(auth: AuthContext, projectUuid: string): Promise<ProjectDesignSources> {
  const where = await requireProjectDesignRead(auth, projectUuid);
  const rows = await prisma.designLink.findMany({ where, ...NEWEST_LINKS, select: { uuid: true, proposalUuid: true, documentUuid: true, createdAt: true } });
  const { groups, ...totals } = await groupNewestLinks(where, rows);
  return {
    sources: groups.map(({ links, ...owner }) => ({ ...owner, count: links.length, newestAt: links[0].row.createdAt.toISOString() })),
    ...totals,
  };
}
