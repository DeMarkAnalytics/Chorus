import { ApiError } from "@/lib/api-handler";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import { loadLink, refOfLink, type LinkRow } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider, httpUrlOrNull } from "./provider-call";
import { isDesignProviderError, type DesignProvider, type ProviderContext } from "./provider";

const RENEW_WITHIN = 7 * 86_400_000;
const CLAIM_TTL = 60_000;

export type EmbedReason = "unsupported" | "no_credential" | "pending" | "not_saved" | "failed" | "not_opened";
interface Preview {
  embedUrl: string | null;
  embedReason: EmbedReason | null;
}
const unavailable = (embedReason: EmbedReason): Preview => ({ embedUrl: null, embedReason });
const aad = (link: LinkRow) => secretAad("design-embed", link.companyUuid, link.providerId, link.uuid);

async function resolvePreview(link: LinkRow, provider: DesignProvider, ctx: ProviderContext, write: boolean): Promise<Preview> {
  if (link.kind === "frame") return unavailable("unsupported");
  if (!provider.capabilities.embed || !provider.embedUrl) return unavailable("unsupported");
  const ref = refOfLink(link);
  const urlFor = async (grant?: string): Promise<Preview> => {
    const embedUrl = httpUrlOrNull(await provider.embedUrl!(ctx, ref, grant));
    return embedUrl ? { embedUrl, embedReason: null } : unavailable("failed");
  };
  // Providers that construct direct embeds need no grant or key.
  if (!provider.openEmbed) return write ? urlFor() : unavailable("unsupported");
  if (link.kind !== "file") return unavailable("unsupported");
  if (!getSecretBoxStatus().available) return unavailable("failed");

  const where = { uuid: link.uuid, companyUuid: link.companyUuid };
  const row = await prisma.designLink.findFirst({
    where, select: { embedGrant: true, embedGrantExpiresAt: true },
  });
  if (!row) return unavailable("failed");
  const expiry = row.embedGrantExpiresAt?.getTime() ?? 0;
  const live = row.embedGrant && expiry > Date.now() ? decryptSecret(row.embedGrant, aad(link)) : null;
  const canWrite = write && !!ctx.credential && ctx.credentialScope === "write";
  if (live && (!canWrite || !provider.renewEmbed || expiry > Date.now() + RENEW_WITHIN)) return urlFor(live);
  if (!canWrite) return unavailable(write ? "no_credential" : "not_opened");

  // Compare the observed grant as well as the lease. Another session may have already
  // finished and released its claim between our read and this update.
  const claim = new Date();
  const claimed = await prisma.designLink.updateMany({
    where: {
      ...where, embedGrant: row.embedGrant ?? null, embedGrantExpiresAt: row.embedGrantExpiresAt ?? null,
      OR: [{ embedGrantClaimedAt: null }, { embedGrantClaimedAt: { lt: new Date(claim.getTime() - CLAIM_TTL) } }],
    },
    data: { embedGrantClaimedAt: claim },
  });
  if (!claimed.count) return unavailable("pending");

  const owner = { ...where, embedGrantClaimedAt: claim };
  let clear = false;
  let stored = false;
  try {
    let next;
    if (live && provider.renewEmbed) {
      try {
        const { expiresAt } = await provider.renewEmbed(ctx, ref, live);
        next = { grant: live, expiresAt };
      } catch (error) {
        if (!isDesignProviderError(error) || error.code !== "not_found") {
          return expiry > Date.now() ? urlFor(live) : unavailable("failed");
        }
        clear = true;
      }
    }
    ctx.signal.throwIfAborted();
    next ??= await provider.openEmbed(ctx, ref);
    ctx.signal.throwIfAborted();
    if (!next) {
      clear = true;
      return unavailable("not_saved");
    }
    if (!next.grant || !(next.expiresAt.getTime() > Date.now())) return unavailable("failed");
    const saved = await prisma.designLink.updateMany({
      where: owner,
      data: { embedGrant: encryptSecret(next.grant, aad(link)), embedGrantExpiresAt: next.expiresAt, embedGrantClaimedAt: null },
    });
    stored = saved.count === 1;
    return stored ? urlFor(next.grant) : unavailable("pending");
  } finally {
    if (!stored) {
      await prisma.designLink.updateMany({
        where: owner,
        data: { embedGrantClaimedAt: null, ...(clear ? { embedGrant: null, embedGrantExpiresAt: null } : {}) },
      });
    }
  }
}

// Keep errors from operations handling secrets out of the generic provider logger and response.
export async function previewForLink(link: LinkRow, writer?: AuthContext): Promise<Preview> {
  const result = await callDesignProvider({
    companyUuid: link.companyUuid, providerId: link.providerId, actors: writer ? [credentialActorOf(writer)] : [],
  }, async (provider, ctx) => {
    try {
      return await resolvePreview(link, provider, ctx, !!writer);
    } catch (error) {
      return unavailable(isDesignProviderError(error) && error.code === "auth" ? "no_credential" : "failed");
    }
  });
  if (result.ok) return { embedUrl: result.embedUrl, embedReason: result.embedReason };
  // A provider that ignores cancellation during renewal may still have a live grant.
  if (writer && result.code === "timeout") return previewForLink(link);
  return unavailable("failed");
}

export async function readPreview(auth: AuthContext, linkUuid: string) {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Design previews are only available to users", 403);
  requireDesignPermission(auth, "read");
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "viewer");
  return previewForLink(link);
}

export async function endPreview(auth: AuthContext, link: LinkRow, ciphertext: string) {
  try {
    const grant = decryptSecret(ciphertext, aad(link));
    await callDesignProvider({
      companyUuid: link.companyUuid, providerId: link.providerId, actors: [credentialActorOf(auth)],
    }, async (provider, ctx) => {
      try {
        await provider.closeEmbed?.(ctx, refOfLink(link), grant);
      } catch {
        // Never log upstream errors containing a share address.
      }
      return {};
    });
  } catch {
    // Unlink is committed. An unreachable grant will expire at the provider.
  }
}
