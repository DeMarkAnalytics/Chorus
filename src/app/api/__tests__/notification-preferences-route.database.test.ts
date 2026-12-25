// The preferences route against the real Prisma engine on PGlite: what a save may change in the row.
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NOTIFICATION_PREFERENCE_KEYS } from "@/services/notification.service";
import type { AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../../generated/prisma/client";
import { callRoute, createWorld, startDatabase } from "../../../services/design-plugins/__tests__/design-database-kit";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown, auth: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), getAuthContext: state.auth }));

const ALL_ON = Object.fromEntries(NOTIFICATION_PREFERENCE_KEYS.map((key) => [key, true]));

describe("PUT /api/notifications/preferences", () => {
  let db: PrismaClient;
  let stop: () => Promise<void>;
  let route: typeof import("../notifications/preferences/route");
  let caller: AuthContext;
  let agent: AuthContext;
  let other: AuthContext; // a user of another company

  beforeAll(async () => {
    ({ db, stop } = await startDatabase());
    state.db = db;
    route = await import("../notifications/preferences/route");
  }, 60_000);
  afterAll(async () => { await stop?.(); });

  beforeEach(async () => {
    const world = await createWorld(db);
    caller = world.person;
    agent = await world.newAgent("Agent", ["developer_agent"]);
    other = (await createWorld(db)).person;
    state.auth.mockReset().mockResolvedValue(caller);
  });

  const save = (body: unknown) => callRoute(route.PUT, {}, body, "PUT");
  const rowOf = (owner: AuthContext) => db.notificationPreference.findUnique({
    where: { ownerType_ownerUuid: { ownerType: owner.type, ownerUuid: owner.actorUuid } },
  });
  const settingsOf = async (owner: AuthContext) => {
    const row = await rowOf(owner);
    return Object.fromEntries(NOTIFICATION_PREFERENCE_KEYS.map((key) => [key, row?.[key]]));
  };
  /** The row's other columns, pointed at another company's user. */
  const columns = () => ({
    id: 987_654,
    uuid: "11111111-1111-4111-8111-111111111111",
    companyUuid: other.companyUuid,
    ownerType: "agent",
    ownerUuid: other.actorUuid,
    createdAt: "2001-01-01T00:00:00.000Z",
    updatedAt: "2001-01-01T00:00:00.000Z",
  });
  const foreign = () => ({ ...columns(), somethingElse: true });
  const extras: [string, () => Record<string, unknown>][] = [
    ["the row's other columns", columns],
    ["the owner columns alone", () => ({ companyUuid: other.companyUuid, ownerType: "user", ownerUuid: other.actorUuid })],
    ["an unknown field", () => ({ somethingElse: true })],
    ["columns and an unknown field", foreign],
  ];
  const rowsOfBoth = () => db.notificationPreference.findMany({
    where: { companyUuid: { in: [caller.companyUuid, other.companyUuid] } }, orderBy: { id: "asc" },
  });

  it("knows every on/off column of the table", async () => {
    const found = await db.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_name = 'NotificationPreference' AND data_type = 'boolean'`;
    expect(found.map((column) => column.column_name).sort()).toEqual([...NOTIFICATION_PREFERENCE_KEYS].sort());
  });

  it.each(extras)("creates the row for the caller when the request also has %s", async (_name, extra) => {
    const before = Date.now();
    const { status, body } = await save({ ...extra(), taskAssigned: false });
    expect(status).toBe(200);

    const rows = await rowsOfBoth();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ companyUuid: caller.companyUuid, ownerType: "user", ownerUuid: caller.actorUuid });
    expect(row.id).not.toBe(columns().id);
    expect(row.uuid).not.toBe(columns().uuid);
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row).not.toHaveProperty("somethingElse");
    expect(await settingsOf(caller)).toEqual({ ...ALL_ON, taskAssigned: false });
    expect(body.data).toEqual({ uuid: row.uuid, ownerType: "user", ownerUuid: caller.actorUuid, ...ALL_ON, taskAssigned: false });
  });

  it.each(extras)("keeps an existing row with its owner when the request also has %s", async (_name, extra) => {
    expect((await save({ commentAdded: false })).status).toBe(200);
    const mine = await rowOf(caller);

    const { status, body } = await save({ ...extra(), taskAssigned: false });
    expect(status).toBe(200);

    const { updatedAt: _updatedAt, ...kept } = mine!;
    const rows = await rowsOfBoth();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...kept, taskAssigned: false });
    expect(rows[0].updatedAt.getTime()).toBeGreaterThanOrEqual(mine!.updatedAt.getTime());
    expect(body.data).toMatchObject({ uuid: mine!.uuid, ownerType: "user", ownerUuid: caller.actorUuid, commentAdded: false, taskAssigned: false });
  });

  it("leaves another owner's row alone when the request names it", async () => {
    expect((await save({ commentAdded: false })).status).toBe(200);
    state.auth.mockResolvedValue(other);
    expect((await save({ mentioned: false })).status).toBe(200);
    const [mine, theirs] = [await rowOf(caller), await rowOf(other)];

    state.auth.mockResolvedValue(caller);
    const { status } = await save({
      id: theirs!.id, uuid: theirs!.uuid, companyUuid: other.companyUuid, ownerType: "user", ownerUuid: other.actorUuid, mentioned: true,
    });
    expect(status).toBe(200);

    expect(await rowOf(other)).toEqual(theirs);
    const { updatedAt: _updatedAt, ...kept } = mine!;
    expect(await rowOf(caller)).toMatchObject({ ...kept, mentioned: true });
    expect(await rowsOfBoth()).toHaveLength(2);
  });

  it("saves an agent's settings under the agent", async () => {
    state.auth.mockResolvedValue(agent);
    expect((await save({ ...foreign(), ownerType: "user", ownerUuid: caller.actorUuid, mentioned: false })).status).toBe(200);
    expect(await rowOf(agent)).toMatchObject({ companyUuid: agent.companyUuid, ownerType: "agent", ownerUuid: agent.actorUuid, mentioned: false });
    expect(await rowOf(caller)).toBeNull();
  });

  it.each([
    ["a string", "false"], ["a number", 0], ["null", null], ["a list", [false]], ["an object", { value: false }],
  ])("refuses a setting that is %s and changes nothing", async (_name, value) => {
    // Without a row: none is created.
    const first = await save({ taskAssigned: false, commentAdded: value });
    expect(first.status).toBe(400);
    expect(first.body).toMatchObject({ success: false, error: { code: "BAD_REQUEST" } });
    expect(await rowOf(caller)).toBeNull();

    // With a row: it stays as it was, the valid setting in the same request included.
    await save({ ideaClaimed: false });
    const stored = await rowOf(caller);
    expect((await save({ taskAssigned: false, commentAdded: value })).status).toBe(400);
    expect(await rowOf(caller)).toEqual(stored);
  });

  it.each([["a list", [{ taskAssigned: false }]], ["a string", "taskAssigned"], ["null", null], ["a number", 1]])(
    "refuses a request that is %s", async (_name, body) => {
      expect((await save(body)).status).toBe(400);
      expect(await rowOf(caller)).toBeNull();
    });

  it("refuses a request that is not JSON", async () => {
    const request = new NextRequest("http://chorus.test/api", { method: "PUT", body: "{taskAssigned" });
    const response = await route.PUT(request, { params: Promise.resolve({}) });
    expect(response.status).toBe(400);
    expect(await rowOf(caller)).toBeNull();
  });

  it("refuses a caller who is not signed in", async () => {
    state.auth.mockResolvedValue(null);
    expect((await save({ taskAssigned: false })).status).toBe(401);
    expect(await db.notificationPreference.count({ where: { companyUuid: caller.companyUuid } })).toBe(0);
  });

  it("saves each setting on its own and leaves the others as they were", async () => {
    const expected: Record<string, boolean> = { ...ALL_ON };
    for (const key of NOTIFICATION_PREFERENCE_KEYS) {
      const { status, body } = await save({ [key]: false });
      expected[key] = false;
      expect(status, key).toBe(200);
      expect(await settingsOf(caller), key).toEqual(expected);
      expect(body.data, key).toMatchObject(expected);
    }
    for (const key of NOTIFICATION_PREFERENCE_KEYS) {
      expect((await save({ [key]: true })).status, key).toBe(200);
      expected[key] = true;
      expect(await settingsOf(caller), key).toEqual(expected);
    }
  });

  it("saves the whole set the settings screen sends, and an empty request changes nothing", async () => {
    // The form sends every setting on each save (notification-preferences-form.tsx).
    const screen = { ...ALL_ON, taskVerified: false, approvalRequested: false, pendingDigest: false };
    expect((await save(screen)).status).toBe(200);
    expect(await settingsOf(caller)).toEqual(screen);

    const { status, body } = await save({});
    expect(status).toBe(200);
    expect(body.data).toMatchObject(screen);
    expect(await settingsOf(caller)).toEqual(screen);
  });
});
