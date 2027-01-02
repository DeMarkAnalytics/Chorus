import { authFetch } from "@/lib/auth-client";
import type { CredentialStatus } from "@/services/design-plugins/credential.service";
import type { DesignAssetRef } from "@/services/design-plugins/provider";
import type { DesignCheck } from "@/services/design-plugins/design-check.service";
import type { DesignSession } from "@/services/design-plugins/session.service";
import type { DesignLinkDto } from "@/services/design-plugins/link.service";
import type { DesignSnapshotDto } from "@/services/design-plugins/snapshot.service";

export type { DesignLinkDto };

export interface DesignTargetRef { proposalUuid?: string; documentUuid?: string }

export interface ProviderView {
  id: string;
  displayName: string;
  capabilities: { embed: boolean; liveSession: boolean; create: boolean; listAssets: boolean; snapshot?: string[] };
  enabled: boolean;
  credential: CredentialStatus;
}

export type DesignPreviewData = Pick<DesignSession, "embedUrl" | "embedOrigin"> & Partial<Pick<DesignSession, "editorUrl" | "embedPending" | "embedReason">>;

export interface DesignApiError { code?: string; message?: string }

// Fired on `window` after a change that can alter the proposal's submission checklist: links, snapshots, the waiver,
// the "Includes UI" mark of an input idea and the list of repositories.
export const PROPOSAL_DESIGN_CHANGED = "proposal-design-changed";
export const notifyProposalDesignChanged = () => window.dispatchEvent(new Event(PROPOSAL_DESIGN_CHANGED));

// Throws the API error body ({ code, message }) on any non-success response.
async function designRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await authFetch(url, { cache: "no-store", ...init });
  } catch {
    throw {} satisfies DesignApiError;
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw (result?.error ?? {}) as DesignApiError;
  return result.data as T;
}

const JSON_HEADERS = { "Content-Type": "application/json" };
const post = (body: unknown): RequestInit => ({ method: "POST", headers: JSON_HEADERS, body: JSON.stringify(body) });

function targetQuery(target: DesignTargetRef) {
  return target.proposalUuid ? `proposalUuid=${encodeURIComponent(target.proposalUuid)}` : `documentUuid=${encodeURIComponent(target.documentUuid ?? "")}`;
}

export const designApi = {
  listLinks: (target: DesignTargetRef) => designRequest<{ links: DesignLinkDto[] }>(`/api/design/links?${targetQuery(target)}`).then((d) => d.links),
  listProviders: () => designRequest<{ providers: ProviderView[] }>("/api/design/providers").then((d) => d.providers),
  link: (target: DesignTargetRef, providerId: string, url: string) => designRequest<{ link: DesignLinkDto }>("/api/design/links", post({ ...target, providerId, url })),
  create: (target: DesignTargetRef, providerId: string, title: string) => designRequest<{ link: DesignLinkDto }>("/api/design/links/create", post({ ...target, providerId, title })),
  unlink: (linkUuid: string) => designRequest<{ uuid: string }>(`/api/design/links/${linkUuid}`, { method: "DELETE" }),
  refresh: (linkUuid: string) => designRequest<{ snapshot: DesignSnapshotDto }>(`/api/design/links/${linkUuid}/snapshot`, { method: "POST" }),
  listAssets: (linkUuid: string) => designRequest<{ assets: DesignAssetRef[] }>(`/api/design/links/${linkUuid}/assets`).then((d) => d.assets),
  preview: (linkUuid: string) => designRequest<Pick<DesignSession, "embedUrl" | "embedReason" | "embedOrigin">>(`/api/design/links/${linkUuid}/preview`),
  waive: (proposalUuid: string, reason: string) => designRequest<unknown>(`/api/proposals/${proposalUuid}/design-waiver`, post({ reason })),
  removeWaiver: (proposalUuid: string) => designRequest<unknown>(`/api/proposals/${proposalUuid}/design-waiver`, { method: "DELETE" }),
  // The check before an approval: which designs of a pending proposal changed since it was submitted.
  check: (proposalUuid: string) => designRequest<DesignCheck>(`/api/proposals/${proposalUuid}/design-check`, { method: "POST" }),
  session: (linkUuid: string, intent?: "share") => designRequest<DesignSession>(`/api/design/links/${linkUuid}/session`, {
    method: "POST", ...(intent && { headers: { "X-Design-Session": intent } }),
  }),
};
