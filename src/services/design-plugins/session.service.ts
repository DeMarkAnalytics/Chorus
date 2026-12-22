import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { agentConnectionFor } from "./connection.service";
import { credentialActorOf } from "./credential.service";
import { previewForLink, type EmbedReason } from "./embed.service";
import { loadLink, refOfLink } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider, httpUrlOrNull } from "./provider-call";
import { DesignProviderError, type AgentConnectionHint, type DesignResult } from "./provider";

export interface DesignSession {
  editorUrl: string;
  embedAvailable: boolean;
  embedOrigin?: string;
  embedReason: EmbedReason | null;
  embedPending: boolean;
  // Only people receive the URL, which may carry a bare share secret.
  embedUrl: string | null;
  // Null when the provider publishes no hint. Secret-free by construction (connection.service).
  agentConnection: AgentConnectionHint | null;
}

// "Open in editor": the editor URL, an optional read-only embed URL and the agent connection hint.
export async function openSession(auth: AuthContext, linkUuid: string, opts: { requireCredential?: boolean; automatic?: boolean } = {}): Promise<DesignResult<DesignSession>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  const ref = refOfLink(link);

  const opened = await callDesignProvider({ companyUuid: auth.companyUuid, providerId: link.providerId, actors: [actor], requireCredential: opts.requireCredential }, async (provider, ctx) => {
    if (!provider.capabilities.liveSession) throw new DesignProviderError("unsupported", "This design provider does not support live sessions");
    const editorUrl = httpUrlOrNull(await provider.editorUrl(ctx, ref));
    if (!editorUrl) throw new DesignProviderError("upstream", "The design provider returned an unusable editor URL");
    return { editorUrl };
  });
  if (!opened.ok) return opened;
  // Opening a panel must not use a visitor's Cloud privileges to publish another person's file.
  const reuseOnly = opts.automatic && link.providerId === "openpencil" && link.createdByUuid !== auth.actorUuid;
  const { embedUrl, embedReason, embedOrigin } = await previewForLink(link, reuseOnly ? undefined : auth);
  return {
    ...opened,
    embedUrl: auth.type === "user" ? embedUrl : null,
    ...(auth.type === "user" && embedOrigin && { embedOrigin }),
    embedAvailable: !!embedUrl,
    embedReason,
    embedPending: embedReason === "pending",
    agentConnection: await agentConnectionFor(auth.companyUuid, link.providerId),
  };
}
