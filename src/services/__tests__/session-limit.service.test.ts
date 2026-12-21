import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAgentLimit, getEffectiveLimit, getEffectiveLimits, setAgentLimit, setCompanyDefault } from "../session-limit.service";

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  agentSessionLimit: {
    findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(),
  },
  activity: { create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx),
} }));
vi.mock("@/lib/auth", () => ({ isUser: (auth: { type: string }) => auth.type === "user" }));

const owner = { type: "user", actorUuid: "owner", companyUuid: "co" } as const;
const admin = { ...owner, actorUuid: "admin" };
const other = { ...owner, actorUuid: "other" };
const key = { ...admin, type: "agent", roles: ["admin_agent"] } as const;
const limit = { unit: "percent", fiveHourSlowPercent: 1, fiveHourStopPercent: 100,
  weeklySlowPercent: 40, weeklyStopPercent: 60 };
const row = { ...limit, uuid: "row", agentUuid: "a" };
const table = tx.agentSessionLimit;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CHORUS_AGENT_DASHBOARD_ADMINS", "admin");
  tx.$queryRaw.mockResolvedValue([{ ownerUuid: "owner" }]);
});

describe("session limits", () => {
  it("prefers overrides regardless of query order and strips metadata", async () => {
    const fallback = { ...limit, fiveHourSlowPercent: 12, agentUuid: null };
    table.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([fallback]).mockResolvedValueOnce([fallback, row]);
    const read = () => getEffectiveLimit("co", "a");
    expect(await read()).toEqual({ source: "builtin", unit: "percent", fiveHourSlowPercent: 70,
      fiveHourStopPercent: 90, weeklySlowPercent: 70, weeklyStopPercent: 90 });
    expect(await read()).toEqual({ ...limit, fiveHourSlowPercent: 12, source: "default" });
    expect(await read()).toEqual({ ...limit, source: "override" });
    expect(table.findMany).toHaveBeenCalledWith({ where: { companyUuid: "co", OR: [{ agentUuid: "a" }, { agentUuid: null }] } });
  });

  it("resolves many agents in one query, parsing only the rows they use", async () => {
    const fallback = { ...limit, agentUuid: null };
    const invalidUnused = { ...limit, weeklySlowPercent: 0, agentUuid: "unused" };
    table.findMany.mockResolvedValue([invalidUnused, row, fallback]);

    const result = await getEffectiveLimits("co", ["a", "b"]);

    expect(table.findMany).toHaveBeenCalledTimes(1);
    expect(table.findMany).toHaveBeenCalledWith({
      where: { companyUuid: "co", OR: [{ agentUuid: { in: ["a", "b"] } }, { agentUuid: null }] },
    });
    expect(result.get("a")).toMatchObject({ source: "override" });
    expect(result.get("b")).toMatchObject({ source: "default" });
  });

  it("falls back to the built-in limit when no row exists", async () => {
    table.findMany.mockResolvedValue([]);
    expect((await getEffectiveLimits("co", ["a"])).get("a")).toMatchObject({ source: "builtin", fiveHourStopPercent: 90 });
  });

  it.each([{ unit: "tokens" }, { weeklySlowPercent: 0 }, { fiveHourStopPercent: 101 },
    { weeklyStopPercent: 60.1 }, { fiveHourSlowPercent: 100 }, { weeklyStopPercent: 39 },
    { weeklySlowPercent: "10" }])("rejects %j", async patch => {
    await expect(setAgentLimit(owner, "a", { ...limit, ...patch })).rejects.toMatchObject({ status: 400 });
    expect(table.create).not.toHaveBeenCalled();
    expect(tx.activity.create).not.toHaveBeenCalled();
  });

  it.each([other, { ...key, roles: [...key.roles] }])("denies $type without write access", async auth => {
    for (const write of [setAgentLimit(auth, "a", limit), clearAgentLimit(auth, "a"), setCompanyDefault(auth, limit)]) {
      await expect(write).rejects.toMatchObject({ status: 403 });
    }
    expect(table.findFirst).not.toHaveBeenCalled();
  });

  it("rejects missing agents and never treats a blank override as a default", async () => {
    tx.$queryRaw.mockResolvedValue([]);
    await expect(setAgentLimit(admin, "foreign", limit)).rejects.toMatchObject({ status: 404 });
    await expect(clearAgentLimit(admin, "")).rejects.toMatchObject({ status: 400 });
  });

  it("reserves the company default for admins", async () => {
    await expect(setCompanyDefault(owner, limit)).rejects.toMatchObject({ status: 403 });
    await setCompanyDefault(admin, limit);
    expect(table.create).toHaveBeenCalledWith({ data: { ...limit, companyUuid: "co", agentUuid: null, updatedByUuid: "admin" } });
    expect(tx.activity.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      targetType: "company", targetUuid: "co", actorUuid: "admin", value: { oldValue: null, newValue: limit },
    }) });
  });

  it.each([admin, owner])("audits each override mutation by $actorUuid", async auth => {
    table.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row).mockResolvedValueOnce(row);
    await setAgentLimit(auth, "a", limit);
    const next = { ...limit, weeklyStopPercent: 80 };
    await setAgentLimit(auth, "a", next);
    await clearAgentLimit(auth, "a");
    await clearAgentLimit(auth, "a");
    expect(table.update).toHaveBeenCalledWith({ where: { uuid: "row", companyUuid: "co" }, data: { ...next, updatedByUuid: auth.actorUuid } });
    expect(table.delete).toHaveBeenCalledTimes(1);
    expect(table.delete).toHaveBeenCalledWith({ where: { uuid: "row", companyUuid: "co" } });
    expect(tx.activity.create.mock.calls.map(([{ data }]) => data.value)).toEqual([
      { oldValue: null, newValue: limit }, { oldValue: limit, newValue: next }, { oldValue: limit, newValue: null },
    ]);
    expect(tx.activity.create).toHaveBeenLastCalledWith({ data: {
      actorType: "user", actorUuid: auth.actorUuid, companyUuid: "co", targetType: "agent",
      targetUuid: "a", action: "session_limit_cleared", value: { oldValue: limit, newValue: null },
    } });
  });
});
