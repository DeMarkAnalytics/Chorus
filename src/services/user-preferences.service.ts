import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import type { UserAuthContext } from "@/types/auth";

// Per-user UI preferences. Only the Pixel View flat-2D switch exists today.
export interface UserPreferences {
  pixelViewFlat2d: boolean;
}

const eligible = (auth: UserAuthContext) => ({
  uuid: auth.actorUuid,
  companyUuid: auth.companyUuid,
  status: "active",
  deletedAt: null,
});

export async function getUserPreferences(auth: UserAuthContext): Promise<UserPreferences> {
  const user = await prisma.user.findFirst({ where: eligible(auth), select: { pixelViewFlat2d: true } });
  if (!user) throw new ApiError("NOT_FOUND", "User not found", 404);
  return { pixelViewFlat2d: user.pixelViewFlat2d };
}

export async function updateUserPreferences(auth: UserAuthContext, input: UserPreferences): Promise<UserPreferences> {
  const users = await prisma.user.updateManyAndReturn({
    where: eligible(auth),
    data: { pixelViewFlat2d: input.pixelViewFlat2d },
    select: { pixelViewFlat2d: true },
  });
  if (!users[0]) throw new ApiError("NOT_FOUND", "User not found", 404);
  return { pixelViewFlat2d: users[0].pixelViewFlat2d };
}
