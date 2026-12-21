import { authFetch } from "@/lib/auth-client";
import type { CredentialStatus } from "@/services/design-plugins/credential.service";
import type { DesignLinkDto } from "@/services/design-plugins/link.service";
import type { DesignSnapshotDto } from "@/services/design-plugins/snapshot.service";

export type { DesignLinkDto, DesignSnapshotDto };

export interface DesignTargetRef { proposalUuid?: string; documentUuid?: string }

export interface ProviderView {
  id: string;
  displayName: string;
  capabilities: { embed: boolean; liveSession: boolean; create: boolean };
  enabled: boolean;
  credential: CredentialStatus;
}

export interface DesignSessionData { editorUrl: string; embedUrl: string | null }

export interface DesignApiError { code?: string; message?: string }

// Throws the API error body ({ code, message }) on any non-success response.
export async function designRequest<T>(url: string, init?: RequestInit): Promise<T> {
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
  session: (linkUuid: string) => designRequest<DesignSessionData>(`/api/design/links/${linkUuid}/session`, { method: "POST" }),
};

// Maps an API failure to a message key under `designLinks.errors`; validation and conflict messages are written for the user.
export function errorKey(error: DesignApiError): string {
  switch (error.code) {
    case "DESIGN_AUTH": return "auth";
    case "DESIGN_NOT_FOUND": return "notFound";
    case "DESIGN_UNSUPPORTED": return "unsupported";
    case "DESIGN_EDITOR_NOT_OPEN": return "editorNotOpen";
    case "DESIGN_TIMEOUT": return "timeout";
    case "DESIGN_UPSTREAM": return "upstream";
    case "FORBIDDEN": return "forbidden";
    default: return "generic";
  }
}

export const isUserMessage = (error: DesignApiError) => (error.code === "VALIDATION_ERROR" || error.code === "CONFLICT") && !!error.message;
