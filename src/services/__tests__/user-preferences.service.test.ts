import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({ findFirst: vi.fn(), updateManyAndReturn: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: prismaMock } }));
import { getUserPreferences, updateUserPreferences } from "../user-preferences.service";

const auth = { type: "user" as const, actorUuid: "self", companyUuid: "tenant" };
const where = { uuid: "self", companyUuid: "tenant", status: "active", deletedAt: null };
beforeEach(() => vi.resetAllMocks());

describe("user preferences", () => {
  it("reads the flat-2D switch for the active tenant user only", async () => {
    prismaMock.findFirst.mockResolvedValue({ pixelViewFlat2d: false });
    await expect(getUserPreferences(auth)).resolves.toEqual({ pixelViewFlat2d: false });
    expect(prismaMock.findFirst).toHaveBeenCalledWith({ where, select: { pixelViewFlat2d: true } });
  });

  it("404s when the user is not eligible", async () => {
    prismaMock.findFirst.mockResolvedValue(null);
    await expect(getUserPreferences(auth)).rejects.toMatchObject({ status: 404 });
  });

  it("writes only the flat-2D switch, scoped to the caller", async () => {
    prismaMock.updateManyAndReturn.mockResolvedValue([{ pixelViewFlat2d: true }]);
    await expect(updateUserPreferences(auth, { pixelViewFlat2d: true })).resolves.toEqual({ pixelViewFlat2d: true });
    expect(prismaMock.updateManyAndReturn).toHaveBeenCalledWith({
      where,
      data: { pixelViewFlat2d: true },
      select: { pixelViewFlat2d: true },
    });
  });

  it("404s an update that matched no user", async () => {
    prismaMock.updateManyAndReturn.mockResolvedValue([]);
    await expect(updateUserPreferences(auth, { pixelViewFlat2d: true })).rejects.toMatchObject({ status: 404 });
  });
});
