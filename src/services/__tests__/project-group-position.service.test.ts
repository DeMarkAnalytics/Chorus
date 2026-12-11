import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixture, events, auth, group, groupMember, project } from "./project-group.fixture";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./project-group.fixture")).fixture.prisma }));
vi.mock("@/lib/event-bus", async () => ({ eventBus: (await import("./project-group.fixture")).events }));
vi.mock("@/services/activity.service", () => ({ createActivityInTx: vi.fn(async () => ({ publish: vi.fn() })) }));
import { createProjectGroup, listProjectGroups, moveProjectGroupPosition, GROUP_LIST_ORDER } from "@/services/project-group.service";

beforeEach(() => { vi.clearAllMocks(); fixture.reset(); });

// Full company order as stored (hidden groups included).
const stored = async (): Promise<string[]> => (await fixture.prisma.projectGroup.findMany({ where: { companyUuid: "c" }, orderBy: GROUP_LIST_ORDER })).map((g: any) => g.uuid);
const visible = async (who: string) => (await listProjectGroups("c", auth(who))).groups.map((g) => g.uuid);
const move = (who: string, uuid: string, after: string | null) => moveProjectGroupPosition(auth(who), uuid, after);
// Public groups are visible and manageable by every user; private ones only by their admin.
const seed = (...layout: string[]) => layout.forEach((uuid) => group(uuid, uuid.startsWith("h") ? "private" : "public"));

describe("GROUP_LIST_ORDER", () => {
  it("keeps creation order while every sortOrder is NULL (createdAt before id)", async () => {
    seed("a", "b", "c");
    const row = (uuid: string) => fixture.state.projectGroup.find((g) => g.uuid === uuid)!;
    row("a").createdAt = new Date("2025-03-01"); row("b").createdAt = new Date("2025-01-01"); row("c").createdAt = new Date("2025-02-01");
    expect(await stored()).toEqual(["b", "c", "a"]);
    expect(await visible("editor")).toEqual(["b", "c", "a"]);
  });
  it("puts positioned groups before unpositioned ones, and a group created after a move last", async () => {
    seed("a", "b", "c");
    await move("editor", "c", null);
    await createProjectGroup({ companyUuid: "c", name: "fresh", visibility: "public" }, auth("admin"));
    const fresh = fixture.state.projectGroup.at(-1)!.uuid;
    expect(await visible("editor")).toEqual(["c", "a", "b", fresh]);
  });
});

describe("moveProjectGroupPosition", () => {
  it.each([
    ["first", "c", null, ["c", "a", "b"]],
    ["middle", "a", "b", ["b", "a", "c"]],
    ["last", "a", "c", ["b", "c", "a"]],
  ])("moves to %s and renumbers densely", async (_name, uuid, after, expected) => {
    seed("a", "b", "c");
    const result = await move("editor", uuid, after);
    expect(result.map((g) => g.uuid)).toEqual(expected);
    expect(await stored()).toEqual(expected);
    expect(fixture.state.projectGroup.map((g) => g.sortOrder).sort()).toEqual([0, 1, 2]);
  });
  it("leaves hidden groups in the same relative order when anchored on a visible group", async () => {
    seed("a", "h1", "b", "h2", "c");
    await move("editor", "c", "a");
    const order = await stored();
    expect(order).toEqual(["a", "c", "h1", "b", "h2"]);
    expect(order.filter((g) => g.startsWith("h"))).toEqual(["h1", "h2"]);
    expect(await visible("editor")).toEqual(["a", "c", "b"]);
  });
  it("puts the group ahead of hidden groups when the anchor is null", async () => {
    seed("h1", "a", "b");
    await move("editor", "b", null);
    expect(await stored()).toEqual(["b", "h1", "a"]);
  });
  it("is stable when dropped where it already is", async () => {
    seed("a", "b", "c");
    await move("editor", "b", "a");
    expect(await stored()).toEqual(["a", "b", "c"]);
  });
  it("rejects a self-anchor with 400 and writes nothing", async () => {
    seed("a", "b");
    await expect(move("editor", "a", "a")).rejects.toMatchObject({ status: 400 });
    expect(fixture.writes).toEqual([]);
  });
  it.each([["unknown", "nope"], ["invisible", "h"]])("rejects an %s anchor with 404 and writes nothing", async (_name, anchor) => {
    seed("a", "h", "b");
    await expect(move("editor", "a", anchor)).rejects.toMatchObject({ status: 404 });
    expect(fixture.writes).toEqual([]);
  });
  it("rejects an unknown or invisible dragged group with 404", async () => {
    seed("a", "h");
    await expect(move("editor", "nope", null)).rejects.toMatchObject({ status: 404 });
    await expect(move("editor", "h", null)).rejects.toMatchObject({ status: 404 });
    expect(fixture.writes).toEqual([]);
  });
  it("refuses a caller who cannot manage the dragged group with 403", async () => {
    seed("a", "b");
    group("p"); groupMember("p", "viewer", "viewer"); project("child", "p");
    await expect(move("viewer", "p", "a")).rejects.toMatchObject({ status: 403 });
    expect(fixture.writes).toEqual([]);
    expect(fixture.events).toEqual([]);
  });
  it("lets a group manager move a private group", async () => {
    seed("a"); group("p"); groupMember("p", "local", "admin");
    expect((await move("local", "p", null)).map((g) => g.uuid)).toEqual(["p", "a"]);
  });
  it("locks every company group, hidden ones included, and ignores other companies", async () => {
    seed("a", "h", "b"); group("foreign", "public");
    fixture.state.projectGroup.find((g) => g.uuid === "foreign")!.companyUuid = "other";
    await move("editor", "b", null);
    expect(fixture.locks.filter((l) => l.table === "group").map((l) => l.uuid)).toEqual(["a", "b", "h"]);
    expect(fixture.state.projectGroup.find((g) => g.uuid === "foreign")!.sortOrder).toBeNull();
  });
  it("locks a group created while the move waits for its locks, then renumbers it too", async () => {
    seed("a", "b");
    fixture.onLock = () => { group("late", "public"); };
    await move("editor", "b", null);
    expect(fixture.locks.filter((l) => l.table === "group").map((l) => l.uuid)).toEqual(["a", "b", "a", "b", "late"]);
    expect(await stored()).toEqual(["b", "a", "late"]);
    expect(fixture.state.projectGroup.map((g) => g.sortOrder).sort()).toEqual([0, 1, 2]);
  });
  it("does not bump updatedAt, so search keeps its own order", async () => {
    seed("a", "b", "c");
    fixture.state.projectGroup.forEach((g) => { g.updatedAt = new Date("2020-01-01"); });
    const before = fixture.state.projectGroup.map((g) => [g.uuid, g.updatedAt.getTime()]);
    await move("editor", "c", null);
    expect(fixture.state.projectGroup.map((g) => [g.uuid, g.updatedAt.getTime()])).toEqual(before);
  });
  it("audits the move and publishes a project_group event after the transaction", async () => {
    seed("a", "b");
    await move("editor", "b", null);
    expect(fixture.state.comment).toEqual([expect.objectContaining({
      targetType: "project_group", targetUuid: "b", authorUuid: "editor",
      content: JSON.stringify({ action: "group_reordered", afterGroupUuid: null }),
    })]);
    expect(fixture.events).toEqual([{ type: "change", inTransaction: false, data: expect.objectContaining({
      entityType: "project_group", entityUuid: "b", action: "updated", companyUuid: "c", actorUuid: "editor",
    }) }]);
    expect(events.emitChange).toHaveBeenCalledTimes(1);
  });
  it("rolls back every renumber when a write fails", async () => {
    seed("a", "b", "c");
    fixture.failWrite = "comment";
    await expect(move("editor", "c", null)).rejects.toThrow("forced comment failure");
    expect(fixture.state.projectGroup.map((g) => g.sortOrder)).toEqual([null, null, null]);
    expect(fixture.events).toEqual([]);
  });
});
