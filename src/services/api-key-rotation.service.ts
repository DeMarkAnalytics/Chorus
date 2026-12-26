import { publishAccountAccessChanged } from "@/lib/account-access-events";
import { generateApiKey } from "@/lib/api-key";
import { prisma } from "@/lib/prisma";

const GRACE_MS = 5 * 60 * 1000;

type PresentedKey = {
  name: string | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  graceUntil: Date | null;
};

export async function rotateAgentKey(companyUuid: string, agentUuid: string, presentedKeyUuid: string) {
  const result = await prisma.$transaction(async tx => {
    // Serialize rotations for the whole agent, including requests using different keys.
    const agents = await tx.$queryRaw<{ uuid: string }[]>`
      SELECT "uuid" FROM "Agent"
      WHERE "uuid" = ${agentUuid} AND "companyUuid" = ${companyUuid} AND "builtInKind" IS NULL
      FOR UPDATE
    `;
    if (!agents.length) return null;

    // Lock the presented key as well, so a concurrent administrative revocation
    // completes before this eligibility check or waits for rotation to commit.
    const [presented] = await tx.$queryRaw<PresentedKey[]>`
      SELECT "name", "expiresAt", "revokedAt", "graceUntil" FROM "ApiKey"
      WHERE "uuid" = ${presentedKeyUuid} AND "companyUuid" = ${companyUuid} AND "agentUuid" = ${agentUuid}
      FOR UPDATE
    `;
    const now = new Date();
    if (!presented || presented.revokedAt || presented.graceUntil ||
        (presented.expiresAt && presented.expiresAt <= now)) return null;

    const graceUntil = new Date(Math.min(now.getTime() + GRACE_MS, presented.expiresAt?.getTime() ?? Infinity));
    const { key, hash, prefix } = generateApiKey();

    await tx.apiKey.updateMany({
      where: { companyUuid, agentUuid, revokedAt: null, graceUntil: { gt: now } },
      data: { revokedAt: now },
    });
    await tx.apiKey.update({
      where: { uuid: presentedKeyUuid },
      data: { graceUntil },
    });
    const replacement = await tx.apiKey.create({
      data: {
        companyUuid, agentUuid, keyHash: hash, keyPrefix: prefix,
        name: presented.name, expiresAt: presented.expiresAt,
      },
      select: { uuid: true },
    });
    await tx.apiKeyRotationAudit.create({
      data: { companyUuid, agentUuid, oldKeyUuid: presentedKeyUuid, newKeyUuid: replacement.uuid, createdAt: now },
    });

    return { apiKey: key, expiresOldKeyAt: graceUntil.toISOString() };
  });

  if (result) publishAccountAccessChanged({ companyUuid, agentUuid });
  return result;
}
