import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import { cleanRef } from "./link.service";
import { loadLink, refOfLink } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { DesignProviderError, type DesignAssetRef, type DesignResult } from "./provider";
import { callDesignProvider } from "./provider-call";

export async function listAssets(auth: AuthContext, linkUuid: string): Promise<DesignResult<{ assets: DesignAssetRef[] }>> {
  requireDesignPermission(auth, "read");
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "viewer");

  return callDesignProvider({ companyUuid: auth.companyUuid, providerId: link.providerId, actors: [credentialActorOf(auth)] }, async (provider, ctx) => {
    if (link.kind !== "file" || !provider.listAssets) {
      throw new DesignProviderError("unsupported", "This design link does not support listing frames");
    }
    const frames = await provider.listAssets(ctx, refOfLink(link));
    const assets = frames.map((frame): DesignAssetRef => {
      const clean = cleanRef(frame);
      if (!clean || clean.kind !== "frame" || frame.providerId !== link.providerId) {
        throw new DesignProviderError("upstream", "The design provider returned an unusable frame");
      }
      // Link by ID only. Even a bare provider URL fragment can carry a secret.
      return {
        providerId: link.providerId, kind: clean.kind, externalId: clean.externalId,
        title: clean.title ?? undefined,
      };
    });
    return { assets };
  });
}
