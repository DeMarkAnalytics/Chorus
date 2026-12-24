import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import type { DesignAssetKind, DesignAssetRef } from "./provider";

// Explicit select everywhere: DesignSnapshot rows carry image bytes and must never ride along by default.
export const LINK_SELECT = {
  uuid: true, companyUuid: true, projectUuid: true, proposalUuid: true, documentUuid: true,
  providerId: true, externalId: true, kind: true, url: true, title: true, createdByUuid: true, createdAt: true,
} as const;

export interface LinkRow {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  proposalUuid: string | null;
  documentUuid: string | null;
  providerId: string;
  externalId: string;
  kind: string;
  url: string | null;
  title: string | null;
  createdByUuid: string;
  createdAt: Date;
}

// PostgreSQL text can't hold a NUL, and a title is one line.
export function cleanTitle(title: unknown): string | null {
  return typeof title === "string" ? title.replace(/\p{Cc}+/gu, " ").trim().slice(0, 300) || null : null;
}

export function refOfLink(link: LinkRow): DesignAssetRef {
  return {
    providerId: link.providerId,
    externalId: link.externalId,
    kind: link.kind as DesignAssetKind,
    url: link.url ?? undefined,
    title: link.title ?? undefined,
  };
}

export async function loadLink(companyUuid: string, linkUuid: string): Promise<LinkRow> {
  const link = await prisma.designLink.findFirst({ where: { uuid: linkUuid, companyUuid }, select: LINK_SELECT });
  if (!link) throw new ApiError("NOT_FOUND", "Design link not found", 404);
  return link;
}
