import { ApiError } from "@/lib/api-handler";
import { didUpdate } from "@/lib/conditional-update";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret, getSecretBoxStatus, secretAad } from "@/lib/secret-box";
import { requireProjectAccess } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { credentialActorOf } from "./credential.service";
import { loadLink, refOfLink, type LinkRow } from "./link-row";
import { requireDesignPermission } from "./permissions";
import { callDesignProvider, httpUrlOrNull, withProviderTimeout } from "./provider-call";
import { isDesignProviderError, type DesignProvider, type ProviderContext } from "./provider";

const RENEW_WITHIN = 7 * 86_400_000;
const CLAIM_TTL = 60_000;

export type EmbedReason = "unsupported" | "no_credential" | "pending" | "not_saved" | "failed" | "not_opened";
interface Preview {
  embedOrigin?: string;
  embedUrl: string | null;
  embedReason: EmbedReason | null;
}
const unavailable = (embedReason: EmbedReason): Preview => ({ embedUrl: null, embedReason });
// Bind even a late result to the configuration that issued it. A different
// server must never see it in an iframe, renewal or close request.
const aad = (link: LinkRow, ctx: ProviderContext) =>
  secretAad("design-embed", link.companyUuid, link.providerId, link.uuid,
    // OpenPencil shares are scoped to the Cloud server (including its path). The MCP
    // hint and default workspace for new files do not change the issuer of existing links.
    JSON.stringify(link.providerId === "openpencil" ? { baseUrl: ctx.config.baseUrl } : ctx.config));

function readGrant(ciphertext: string, binding: string): string | null {
  try {
    return decryptSecret(ciphertext, binding);
  } catch {
    // An old configuration or key cannot authorize a preview in the current one.
    return null;
  }
}

async function resolvePreview(link: LinkRow, provider: DesignProvider, ctx: ProviderContext, attempt: { write: boolean; checkingGrant: boolean }): Promise<Preview> {
  const { write } = attempt;
  if (link.kind === "frame") return unavailable("unsupported");
  if (!provider.capabilities.embed || !provider.embedUrl) return unavailable("unsupported");
  const ref = refOfLink(link);
  const urlFor = async (grant?: string): Promise<Preview> => {
    const embedUrl = httpUrlOrNull(await provider.embedUrl!(ctx, ref, grant));
    if (!embedUrl) return unavailable("failed");
    // Supply the origin from the same configuration that authenticated the grant.
    // Readers do not have access to plugin settings.
    if (provider.id === "openpencil") {
      const base = httpUrlOrNull(ctx.config.baseUrl);
      if (!base || new URL(base).origin !== new URL(embedUrl).origin) return unavailable("failed");
      return { embedUrl, embedReason: null, embedOrigin: new URL(base).origin };
    }
    return { embedUrl, embedReason: null };
  };
  // Providers that construct direct embeds need no grant or key.
  if (!provider.openEmbed) return write ? urlFor() : unavailable("unsupported");
  if (link.kind !== "file") return unavailable("unsupported");
  if (!getSecretBoxStatus().available) return unavailable("failed");

  const where = { uuid: link.uuid, companyUuid: link.companyUuid };
  const row = await prisma.designLink.findFirst({
    where, select: { embedGrant: true, embedGrantExpiresAt: true, embedGrantClaimedAt: true },
  });
  if (!row) return unavailable("failed");
  const expiry = row.embedGrantExpiresAt?.getTime() ?? 0;
  const binding = aad(link, ctx);
  const live = row.embedGrant && expiry > Date.now() ? readGrant(row.embedGrant, binding) : null;
  const reuse = async (grant: string) => {
    ctx.signal.throwIfAborted();
    if (provider.canReuseEmbed) {
      attempt.checkingGrant = true;
      if (!await provider.canReuseEmbed(ctx, ref, grant)) return unavailable("failed");
    }
    return urlFor(grant);
  };
  const canWrite = write && !!ctx.credential && ctx.credentialScope === "write";
  if (live && (!canWrite || !provider.renewEmbed || expiry > Date.now() + RENEW_WITHIN)) return reuse(live);
  if (!canWrite && row.embedGrant && expiry > Date.now()) return unavailable("failed");
  // An automatic retry from a different writer can observe the claim without
  // obtaining permission to make a second share on that writer's behalf.
  if (!canWrite && row.embedGrantClaimedAt && row.embedGrantClaimedAt.getTime() > Date.now() - CLAIM_TTL) {
    return unavailable("pending");
  }
  if (!canWrite) return unavailable(write ? "no_credential" : "not_opened");

  // Compare the observed grant as well as the lease. Another session may have already
  // finished and released its claim between our read and this update.
  const claim = new Date();
  const claimed = await didUpdate(prisma.designLink.update({
    where: {
      ...where, embedGrant: row.embedGrant ?? null, embedGrantExpiresAt: row.embedGrantExpiresAt ?? null,
      OR: [{ embedGrantClaimedAt: null }, { embedGrantClaimedAt: { lt: new Date(claim.getTime() - CLAIM_TTL) } }],
    },
    data: { embedGrantClaimedAt: claim },
    select: { uuid: true },
  }));
  if (!claimed) return unavailable("pending");

  const owner = { ...where, embedGrantClaimedAt: claim };
  let clear = false;
  let stored = false;
  let next: { grant: string; expiresAt: Date } | null = null;
  try {
    ctx.signal.throwIfAborted();
    if (live && provider.renewEmbed) {
      try {
        const { expiresAt } = await provider.renewEmbed(ctx, ref, live);
        next = { grant: live, expiresAt };
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (!isDesignProviderError(error) || error.code !== "not_found") {
          return expiry > Date.now() ? reuse(live) : unavailable("failed");
        }
        clear = true;
      }
    }
    if (!next) {
      ctx.signal.throwIfAborted();
      next = await provider.openEmbed(ctx, ref);
    }
    ctx.signal.throwIfAborted();
    if (!next) {
      clear = true;
      return unavailable("not_saved");
    }
    if (!next.grant || !(next.expiresAt.getTime() > Date.now())) return unavailable("failed");
    stored = await didUpdate(prisma.designLink.update({
      where: owner,
      data: { embedGrant: encryptSecret(next.grant, binding), embedGrantExpiresAt: next.expiresAt, embedGrantClaimedAt: null },
      select: { uuid: true },
    }));
    return stored ? urlFor(next.grant) : unavailable("pending");
  } finally {
    if (!stored) {
      // Unlink can commit during a provider call. Close a discarded creation, or
      // a late renewal only if the link vanished. A competing owner may still use it.
      if (next?.grant && (next.grant !== live || !(await prisma.designLink.count({ where })))) {
        await closeGrant(provider, ctx, link, next.grant);
      }
      await didUpdate(prisma.designLink.update({
        where: owner,
        data: { embedGrantClaimedAt: null, ...(clear ? { embedGrant: null, embedGrantExpiresAt: null } : {}) },
        select: { uuid: true },
      }));
    }
  }
}

// Keep errors from operations handling secrets out of the generic provider logger and response.
export async function previewForLink(link: LinkRow, writer?: AuthContext): Promise<Preview> {
  const attempt = { write: !!writer, checkingGrant: false };
  const result = await callDesignProvider({
    companyUuid: link.companyUuid, providerId: link.providerId, actors: writer ? [credentialActorOf(writer)] : [],
  }, async (provider, ctx) => {
    try {
      return await resolvePreview(link, provider, ctx, attempt);
    } catch (error) {
      return unavailable(isDesignProviderError(error) && error.code === "auth" ? "no_credential" : "failed");
    }
  });
  if (result.ok) {
    const { embedUrl, embedReason, embedOrigin } = result;
    return { embedUrl, embedReason, ...(embedOrigin && { embedOrigin }) };
  }
  // A writer can still have a live grant if the renewal or its database writes
  // time out. Never repeat a guest check that already used the timeout budget.
  if (writer && !attempt.checkingGrant && result.code === "timeout") {
    const fallback = await previewForLink(link);
    if (fallback.embedUrl) return fallback;
  }
  return unavailable("failed");
}

export async function readPreview(auth: AuthContext, linkUuid: string) {
  if (auth.type !== "user") throw new ApiError("FORBIDDEN", "Design previews are only available to users", 403);
  requireDesignPermission(auth, "read");
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "viewer");
  return previewForLink(link);
}

async function closeGrant(provider: DesignProvider, ctx: ProviderContext, link: LinkRow, grant: string) {
  if (!provider.closeEmbed) return;
  try {
    // A provider can finish creating a grant after the original signal was aborted.
    await withProviderTimeout((signal) => provider.closeEmbed!({ ...ctx, signal }, refOfLink(link), grant));
  } catch {
    // Never log upstream errors containing a share address. The grant will expire.
  }
}

export async function endPreview(auth: AuthContext, link: LinkRow, ciphertext: string) {
  try {
    await callDesignProvider({
      companyUuid: link.companyUuid, providerId: link.providerId, actors: [credentialActorOf(auth)],
    }, async (provider, ctx) => {
      const grant = readGrant(ciphertext, aad(link, ctx));
      if (grant) await closeGrant(provider, ctx, link, grant);
      return {};
    });
  } catch {
    // Unlink is committed. An unreachable grant will expire at the provider.
  }
}
