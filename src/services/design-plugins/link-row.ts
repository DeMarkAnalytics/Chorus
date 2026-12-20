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

export function refOfLink(link: LinkRow): DesignAssetRef {
  return {
    providerId: link.providerId,
    externalId: link.externalId,
    kind: link.kind as DesignAssetKind,
    url: link.url ?? undefined,
    title: link.title ?? undefined,
  };
}
