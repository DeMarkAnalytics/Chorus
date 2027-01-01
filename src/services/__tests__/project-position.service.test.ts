import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixture, events, auth, group, localMember, project } from "./project-group.fixture";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./project-group.fixture")).fixture.prisma }));
vi.mock("@/lib/event-bus", async () => ({ eventBus: (await import("./project-group.fixture")).events }));
vi.mock("@/services/activity.service", () => ({ createActivityInTx: vi.fn(async () => ({ publish: vi.fn() })) }));
vi.mock("@/services/swarm-revocation.service", () => ({ revokeForExecutor: async () => ({ workerUuids: [], afterCommit: async () => {} }) }));
import { listProjects } from "@/services/project.service";
import { deleteProjectGroup, getGroupDashboard, getProjectGroup, getProjectGroupMovePreview, moveProjectPosition, moveProjectToGroup, PROJECT_IN_GROUP_ORDER } from "@/services/project-group.service";

beforeEach(() => { vi.clearAllMocks(); fixture.reset(); });

const NEWEST = Date.parse("2026-01-01T00:00:00Z");
// Public layout entries are visible to everyone; an "h…" entry is private and hidden from the editor.
// updatedAt falls with the layout index, so an all-NULL group lists in layout order (newest first).
function seed(groupUuid: string | null, ...layout: string[]) {
  if (groupUuid && !fixture.state.projectGroup.some((g) => g.uuid === groupUuid)) group(groupUuid, "public");
  layout.forEach((uuid, i) => {
    project(uuid, groupUuid, uuid.startsWith("h") ? "private" : "public");
    fixture.state.project.find((p) => p.uuid === uuid)!.updatedAt = new Date(NEWEST - i * 1000);
  });
}
const row = (uuid: string) => fixture.state.project.find((p) => p.uuid === uuid)!;
const stored = async (groupUuid: string | null): Promise<string[]> =>
  (await fixture.prisma.project.findMany({ where: { companyUuid: "c", groupUuid }, orderBy: PROJECT_IN_GROUP_ORDER })).map((p: any) => p.uuid);
const move = (who: string, uuid: string, after: string | null) => moveProjectPosition(auth(who), uuid, after);

describe("PROJECT_IN_GROUP_ORDER", () => {
  it("keeps recency order (updatedAt desc) while every sortOrder is NULL", async () => {
    seed("g", "a", "b", "c");
    row("a").updatedAt = new Date("2025-01-01"); row("b").updatedAt = new Date("2025-03-01"); row("c").updatedAt = new Date("2025-02-01");
    expect(await stored("g")).toEqual(["b", "c", "a"]);
    expect((await getProjectGroup("c", "g", auth("editor")))!.projects.map((p) => p.uuid)).toEqual(["b", "c", "a"]);
  });
  it("lists unpositioned projects first, so a project created after a move shows first", async () => {
    seed("g", "a", "b", "c");
    await move("editor", "c", null);
    seed("g", "fresh");
    row("fresh").updatedAt = new Date("2025-01-01");
    expect(await stored("g")).toEqual(["fresh", "c", "a", "b"]);
  });
  it("breaks equal sortOrder and updatedAt by id", async () => {
    seed("g", "a", "b");
    row("a").updatedAt = row("b").updatedAt; row("a").id = 2; row("b").id = 1;
    expect(await stored("g")).toEqual(["b", "a"]);
  });
  it("orders getProjectGroup and the group dashboard by it", async () => {
    seed("g", "a", "b", "c");
    row("a").sortOrder = 1; row("b").sortOrder = 0; row("c").sortOrder = 2;
    expect((await getProjectGroup("c", "g", auth("editor")))!.projects.map((p) => p.uuid)).toEqual(["b", "a", "c"]);
    expect((await getGroupDashboard("c", "g", auth("editor")))!.projects.map((p) => p.uuid)).toEqual(["b", "a", "c"]);
  });
  it("leaves listProjects in recency order, whatever sortOrder says", async () => {
    seed(null, "a", "b", "c");
    row("a").sortOrder = 2; row("b").sortOrder = 1; row("c").sortOrder = 0;
    const { projects } = await listProjects({ companyUuid: "c", skip: 0, take: 50, auth: auth("editor") });
    expect(projects.map((p: any) => p.uuid)).toEqual(["a", "b", "c"]);
    expect(fixture.prisma.project.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { updatedAt: "desc" } }));
  });
});

describe.each([["a group", "g"], ["Ungrouped", null]] as const)("moveProjectPosition in %s", (_label, groupUuid) => {
  it.each([
    ["first", "c", null, ["c", "a", "b"]],
    ["middle", "a", "b", ["b", "a", "c"]],
    ["last", "a", "c", ["b", "c", "a"]],
  ])("moves to the %s slot and renumbers densely", async (_slot, uuid, after, expected) => {
    seed(groupUuid, "a", "b", "c");
    const result = await move("editor", uuid, after);
    expect(result.map((p) => p.uuid)).toEqual(expected);
    expect(await stored(groupUuid)).toEqual(expected);
    expect(fixture.state.project.map((p) => p.sortOrder).sort()).toEqual([0, 1, 2]);
  });
  it("keeps hidden projects in the same relative order when anchored on a visible one", async () => {
    seed(groupUuid, "a", "h1", "b", "h2", "c");
    await move("editor", "c", "a");
    const order = await stored(groupUuid);
    expect(order).toEqual(["a", "c", "h1", "b", "h2"]);
    expect(order.filter((p) => p.startsWith("h"))).toEqual(["h1", "h2"]);
    expect((await moveProjectPosition(auth("editor"), "b", "a")).map((p) => p.uuid)).toEqual(["a", "b", "c"]);
  });
  it("puts the project ahead of hidden and unpositioned ones when the anchor is null", async () => {
    seed(groupUuid, "h1", "a", "b");
    await move("editor", "b", null);
    expect(await stored(groupUuid)).toEqual(["b", "h1", "a"]);
  });
  it("is stable when dropped where it already is", async () => {
    seed(groupUuid, "a", "b", "c");
    await move("editor", "b", "a");
    expect(await stored(groupUuid)).toEqual(["a", "b", "c"]);
  });
  it("rejects a self-anchor with 400 and writes nothing", async () => {
    seed(groupUuid, "a", "b");
    await expect(move("editor", "a", "a")).rejects.toMatchObject({ status: 400 });
    expect(fixture.writes).toEqual([]);
  });
  it.each([["unknown", "nope"], ["invisible", "h"], ["in another group", "other"], ["in the other scope (Ungrouped vs a group)", "elsewhere"]])(
    "rejects an anchor that is %s with 404 and writes nothing", async (_name, anchor) => {
      seed(groupUuid, "a", "h", "b");
      seed("g2", "other"); seed(groupUuid === null ? "g" : null, "elsewhere");
      await expect(move("editor", "a", anchor)).rejects.toMatchObject({ status: 404 });
      expect(fixture.writes).toEqual([]);
      expect(fixture.events).toEqual([]);
    },
  );
  it("rejects an unknown or invisible dragged project with 404", async () => {
    seed(groupUuid, "a", "h");
    await expect(move("editor", "nope", null)).rejects.toMatchObject({ status: 404 });
    await expect(move("editor", "h", null)).rejects.toMatchObject({ status: 404 });
    expect(fixture.writes).toEqual([]);
  });
  it("refuses a caller who cannot manage the dragged project with 403, before any lock", async () => {
    seed(groupUuid, "a", "b");
    project("secret", groupUuid, "private"); localMember("secret", "viewer", "viewer");
    await expect(move("viewer", "secret", "a")).rejects.toMatchObject({ status: 403 });
    expect(fixture.writes).toEqual([]);
    expect(fixture.locks).toEqual([]);
    expect(fixture.events).toEqual([]);
  });
  it("lets a manager of a private project move it", async () => {
    seed(groupUuid, "a");
    project("p", groupUuid, "private"); localMember("p", "local", "admin");
    expect((await move("local", "p", null)).map((p) => p.uuid)).toEqual(["p", "a"]);
    expect(await stored(groupUuid)).toEqual(["p", "a"]);
  });
  it("does not bump updatedAt, so recency ordering and search keep their meaning", async () => {
    seed(groupUuid, "a", "b", "c");
    const before = fixture.state.project.map((p) => [p.uuid, p.updatedAt.getTime()]);
    await move("editor", "c", null);
    expect(fixture.state.project.map((p) => [p.uuid, p.updatedAt.getTime()])).toEqual(before);
  });
  it("writes a project_reordered Activity and publishes one project event after the transaction", async () => {
    seed(groupUuid, "a", "b");
    await move("editor", "b", null);
    expect(fixture.state.activity).toEqual([expect.objectContaining({
      projectUuid: "b", targetType: "project", targetUuid: "b", actorType: "user", actorUuid: "editor",
      action: "project_reordered", value: { groupUuid },
    })]);
    expect(fixture.events).toEqual([{ type: "change", inTransaction: false, data: expect.objectContaining({
      entityType: "project", entityUuid: "b", projectUuid: "b", action: "updated", companyUuid: "c", actorUuid: "editor",
    }) }]);
    expect(events.emitChange).toHaveBeenCalledTimes(1);
  });
  it("rolls back every renumber and publishes nothing when a write fails", async () => {
    seed(groupUuid, "a", "b", "c");
    fixture.failWrite = "activity";
    await expect(move("editor", "c", null)).rejects.toThrow("forced activity failure");
    expect(fixture.state.project.map((p) => p.sortOrder)).toEqual([null, null, null]);
    expect(fixture.events).toEqual([]);
  });
});

describe("moveProjectPosition locking and audit", () => {
  it("locks the group, then its projects in uuid order, and audits the move in the group stream", async () => {
    seed("g", "b", "a");
    await move("editor", "a", null);
    expect(fixture.locks).toEqual([
      { table: "group", uuid: "g", companyUuid: "c" },
      ...["a", "b"].map((uuid) => ({ table: "project", uuid, companyUuid: "c" })),
    ]);
    expect(fixture.state.comment).toEqual([expect.objectContaining({
      targetType: "project_group", targetUuid: "g", authorUuid: "editor",
      content: JSON.stringify({ action: "project_reordered", projectUuid: "a", afterProjectUuid: null }),
    })]);
  });
  it("locks every ungrouped project, hidden ones included, in uuid order, and no other company's", async () => {
    seed(null, "b", "h", "a"); seed("g", "x");
    project("foreign", null, "public"); row("foreign").companyUuid = "other";
    await move("editor", "b", null);
    expect(fixture.locks).toEqual(["a", "b", "h"].map((uuid) => ({ table: "project", uuid, companyUuid: "c" })));
    expect(fixture.state.comment).toEqual([]);
    expect(row("foreign").sortOrder).toBeNull();
  });
  it("locks an ungrouped project created while the move waits for its locks, then renumbers it too", async () => {
    seed(null, "a", "b");
    fixture.onLock = () => { seed(null, "late"); };
    await move("editor", "b", null);
    expect(fixture.locks.map((l) => l.uuid)).toEqual(["a", "b", "late"]);
    expect(await stored(null)).toEqual(["b", "a", "late"]);
    expect(fixture.state.project.map((p) => p.sortOrder).sort()).toEqual([0, 1, 2]);
  });
  it("answers 409 when the project changed group before the lock was granted", async () => {
    seed("g", "a", "b"); seed("g2", "z");
    fixture.onLock = () => { row("b").groupUuid = "g2"; };
    await expect(move("editor", "b", "a")).rejects.toMatchObject({ status: 409 });
    expect(fixture.events).toEqual([]);
  });
  it("retries a deadlocked transaction once", async () => {
    seed("g", "a", "b", "c");
    fixture.prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error("deadlock detected"), { code: "40P01" }));
    expect((await move("editor", "c", null)).map((p) => p.uuid)).toEqual(["c", "a", "b"]);
    expect(fixture.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(events.emitChange).toHaveBeenCalledTimes(1);
  });
  it("gives up after a second deadlock and does not retry other errors", async () => {
    seed("g", "a", "b");
    const deadlock = () => Object.assign(new Error("deadlock detected"), { code: "40P01" });
    fixture.prisma.$transaction.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(deadlock());
    await expect(move("editor", "b", null)).rejects.toThrow("deadlock detected");
    expect(fixture.prisma.$transaction).toHaveBeenCalledTimes(2);
    fixture.prisma.$transaction.mockClear();
    fixture.prisma.$transaction.mockRejectedValueOnce(new Error("boom"));
    await expect(move("editor", "b", null)).rejects.toThrow("boom");
    expect(fixture.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(fixture.events).toEqual([]);
  });
});

describe("moveProjectToGroup with afterProjectUuid", () => {
  const into = (who: string, uuid: string, target: string | null, after?: string | null, token?: string) =>
    moveProjectToGroup("c", uuid, target, auth(who), token, after);

  it.each([
    ["first", null, ["p", "a", "b"]],
    ["middle", "a", ["a", "p", "b"]],
    ["last", "b", ["a", "b", "p"]],
  ])("places the project in the %s slot of the target group, in one transaction", async (_slot, after, expected) => {
    seed("g", "p"); seed("t", "a", "b");
    expect(await into("editor", "p", "t", after)).toMatchObject({ uuid: "p", groupUuid: "t" });
    expect(await stored("t")).toEqual(expected);
    expect(fixture.prisma.$transaction).toHaveBeenCalledTimes(1);
  });
  it("places the project in Ungrouped, locking the ungrouped projects with groups first", async () => {
    seed("g", "p"); seed(null, "a", "b");
    await into("editor", "p", null, "a");
    expect(await stored(null)).toEqual(["a", "p", "b"]);
    expect(fixture.locks.map((l) => `${l.table}:${l.uuid}`)).toEqual(["group:g", "project:a", "project:b", "project:p"]);
  });
  it("keeps hidden projects of the target group in their relative order", async () => {
    seed("g", "p"); seed("t", "h1", "a", "h2", "b");
    await into("editor", "p", "t", "a");
    expect(await stored("t")).toEqual(["h1", "a", "p", "h2", "b"]);
  });
  it("without it, leaves the project unpositioned and drops the old group's sortOrder", async () => {
    seed("g", "a", "p"); seed("t", "x", "y");
    await move("editor", "p", null);
    expect(row("p").sortOrder).toBe(0);
    await into("editor", "p", "t");
    expect(row("p").sortOrder).toBeNull();
    expect(row("x").sortOrder).toBeNull();
    expect(await stored("t")).toEqual(["p", "x", "y"]);
  });
  it("renumbers nothing when the caller omits it", async () => {
    seed("g", "p"); seed("t", "x", "y");
    await into("editor", "p", "t");
    expect(fixture.writes.filter((w) => w.table === "project")).toHaveLength(1);
  });
  it("rejects a self-anchor with 400, and an unknown, invisible or other-group anchor with 404, before writing", async () => {
    seed("g", "p"); seed("t", "a", "h"); seed("u", "other");
    await expect(into("editor", "p", "t", "p")).rejects.toMatchObject({ status: 400 });
    for (const anchor of ["nope", "h", "other"]) await expect(into("editor", "p", "t", anchor)).rejects.toMatchObject({ status: 404 });
    expect(fixture.writes).toEqual([]);
    expect(row("p").groupUuid).toBe("g");
  });
  it("answers 404 when the anchor becomes invisible before the lock is granted, and writes nothing", async () => {
    seed("g", "p"); seed("t", "a", "b");
    fixture.onLock = () => { row("a").visibility = "private"; };
    await expect(into("editor", "p", "t", "a")).rejects.toMatchObject({ status: 404 });
    expect(fixture.writes).toEqual([]);
    expect(row("p").groupUuid).toBe("g");
  });
  it("with the project's own group as target, repositions it instead", async () => {
    seed("g", "a", "b", "c");
    expect(await into("editor", "c", "g", "a")).toMatchObject({ uuid: "c", groupUuid: "g" });
    expect(await stored("g")).toEqual(["a", "c", "b"]);
    expect(fixture.state.activity.map((a) => a.action)).toEqual(["project_reordered"]);
  });
  it("still demands the confirmation token, and places the project once it is given", async () => {
    group("g", "private", false); project("p", "g", "private"); localMember("p", "admin", "viewer");
    seed(null, "u1", "u2");
    const preview = await getProjectGroupMovePreview(auth(), "p", null);
    expect(preview.requiresConfirmation).toBe(true);
    await expect(moveProjectToGroup("c", "p", null, auth(), undefined, "u1")).rejects.toMatchObject({ status: 409 });
    expect(row("p").groupUuid).toBe("g");
    await moveProjectToGroup("c", "p", null, auth(), preview.confirmationToken, "u1");
    expect(row("p")).toMatchObject({ groupUuid: null, sortOrder: 1 });
    expect(await stored(null)).toEqual(["u1", "p", "u2"]);
  });
  it("drops the group's sortOrder from children kept when the group is deleted", async () => {
    seed("g", "a", "b");
    await move("editor", "b", null);
    await deleteProjectGroup("c", "g", false, auth("admin"));
    expect(fixture.state.project.map((p) => [p.groupUuid, p.sortOrder])).toEqual([[null, null], [null, null]]);
  });
  it("retries a deadlocked cross-group move once", async () => {
    seed("g", "p"); seed("t", "a");
    fixture.prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "40P01" }));
    await into("editor", "p", "t", "a");
    expect(await stored("t")).toEqual(["a", "p"]);
  });
});
