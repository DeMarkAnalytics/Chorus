import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { agentConnectionFor } from "./connection.service";
import { credentialActorOf } from "./credential.service";
import { LINK_SELECT, refOfLink } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider, httpUrlOrNull } from "./provider-call";
import { DesignProviderError, type AgentConnectionHint, type DesignResult } from "./provider";

export interface DesignSession {
  editorUrl: string;
  // Null when the provider cannot embed.
  embedUrl: string | null;
  // Null when the provider publishes no hint. Secret-free by construction (connection.service).
  agentConnection: AgentConnectionHint | null;
}

// "Open in editor": the editor URL, an optional read-only embed URL and the agent connection hint.
export async function openSession(auth: AuthContext, linkUuid: string): Promise<DesignResult<DesignSession>> {
  requireDesignPermission(auth, "write");
  const actor = credentialActorOf(auth);
  const link = await prisma.designLink.findFirst({ where: { uuid: linkUuid, companyUuid: auth.companyUuid }, select: LINK_SELECT });
  if (!link) throw new ApiError("NOT_FOUND", "Design link not found", 404);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  const ref = refOfLink(link);

  const opened = await callDesignProvider({ companyUuid: auth.companyUuid, providerId: link.providerId, actors: [actor] }, async (provider, ctx) => {
    if (!provider.capabilities.liveSession) throw new DesignProviderError("unsupported", "This design provider does not support live sessions");
    const editorUrl = httpUrlOrNull(await provider.editorUrl(ctx, ref));
    if (!editorUrl) throw new DesignProviderError("upstream", "The design provider returned an unusable editor URL");
    const embed = provider.capabilities.embed && provider.embedUrl ? await provider.embedUrl(ctx, ref) : null;
    return { editorUrl, embedUrl: httpUrlOrNull(embed) };
  });
  if (!opened.ok) return opened;
  return { ...opened, agentConnection: await agentConnectionFor(auth.companyUuid, link.providerId) };
}
