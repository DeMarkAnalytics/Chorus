import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixture, auth, group, groupMember, localMember, project } from "./project-group.fixture";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./project-group.fixture")).fixture.prisma }));
vi.mock("@/lib/event-bus", async () => ({ eventBus: (await import("./project-group.fixture")).events }));
import { PROJECT_IN_GROUP_ORDER } from "@/services/project-group.service";
import { compareProjectsInGroup, type ProjectOrderKey } from "@/lib/project-order";
import { manageableProjectUuids, requireProjectOperation, type ProjectOperation } from "@/services/project-access.service";
import { isDeadlock } from "@/services/project-group-mutation.service";

beforeEach(() => { vi.clearAllMocks(); fixture.reset(); });

describe("compareProjectsInGroup matches PROJECT_IN_GROUP_ORDER", () => {
  it("sorts a mixed set exactly as the database order does", async () => {
    group("g", "public");
    const orders: (number | null)[] = [null, 3, null, 0, 3, 1, null, 2];
    orders.forEach((sortOrder, i) => {
      project(`p${i}`, "g", "public");
      Object.assign(fixture.state.project[i], { id: i + 1, sortOrder, updatedAt: new Date(Date.UTC(2026, 0, 1 + (i % 3))) });
    });
    const server = (await fixture.prisma.project.findMany({ where: { groupUuid: "g" }, orderBy: PROJECT_IN_GROUP_ORDER })).map((p: any) => p.uuid);
    // The API hands the client updatedAt desc, id asc; the comparator must finish the job.
    const fromApi = [...fixture.state.project].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id - b.id);
    expect(fromApi.sort((a, b) => compareProjectsInGroup(a as ProjectOrderKey, b as ProjectOrderKey)).map((p) => p.uuid)).toEqual(server);
  });
});

describe("manageableProjectUuids matches requireProjectOperation(manage_project)", () => {
  async function single(who: string, uuid: string, op: ProjectOperation = "manage_project") {
    try { await requireProjectOperation(auth(who), uuid, op); return true; } catch { return false; }
  }
  it("agrees for every user across public, private, grouped, member and orphan cases", async () => {
    group("open", "public"); group("closed", "private"); group("lazy", "private", false);
    groupMember("closed", "local", "viewer"); groupMember("open", "viewer", "editor");
    project("pub", null, "public"); project("priv", null, "private");
    project("pub-open", "open", "public"); project("priv-open", "open", "private"); project("priv-closed", "closed", "private");
    project("priv-lazy", "lazy", "private"); project("orphan", "ghost-group", "private");
    localMember("priv", "viewer", "viewer"); localMember("priv", "editor", "editor"); localMember("priv", "local", "admin");
    localMember("priv-open", "viewer", "admin"); localMember("pub", "viewer", "viewer");
    const projects = fixture.state.project.map((p) => ({ uuid: p.uuid, groupUuid: p.groupUuid, visibility: p.visibility }));
    for (const who of ["admin", "editor", "viewer", "local", "outside"]) {
      const batch = await manageableProjectUuids(auth(who), projects);
      for (const p of projects) expect([who, p.uuid, batch.has(p.uuid)]).toEqual([who, p.uuid, await single(who, p.uuid)]);
    }
  });
  it("agrees for an ownerless agent and an agent acting for a member", async () => {
    group("g", "public"); project("pub", "g", "public"); project("priv", "g", "private"); localMember("priv", "local", "admin");
    const projects = fixture.state.project.map((p) => ({ uuid: p.uuid, groupUuid: p.groupUuid, visibility: p.visibility }));
    for (const agent of [{ type: "agent" as const, companyUuid: "c", actorUuid: "a1" }, { type: "agent" as const, companyUuid: "c", actorUuid: "a2", ownerUuid: "local" }]) {
      const batch = await manageableProjectUuids(agent, projects);
      for (const p of projects) {
        let direct = true;
        try { await requireProjectOperation(agent, p.uuid, "manage_project"); } catch { direct = false; }
        expect([p.uuid, batch.has(p.uuid)]).toEqual([p.uuid, direct]);
      }
    }
  });
  it("uses a fixed number of queries however many projects there are", async () => {
    group("g", "public");
    for (let i = 0; i < 30; i++) project(`p${i}`, "g", "public");
    const projects = fixture.state.project.map((p) => ({ uuid: p.uuid, groupUuid: p.groupUuid, visibility: p.visibility }));
    fixture.prisma.projectMember.findMany.mockClear();
    await manageableProjectUuids(auth("editor"), projects);
    expect(fixture.prisma.projectMember.findMany).toHaveBeenCalledTimes(2);
  });
  it("returns an empty set for no projects without querying", async () => {
    fixture.prisma.projectMember.findMany.mockClear();
    expect((await manageableProjectUuids(auth("editor"), [])).size).toBe(0);
    expect(fixture.prisma.projectMember.findMany).not.toHaveBeenCalled();
  });
});

describe("isDeadlock", () => {
  it.each([
    ["a pg error code", Object.assign(new Error("x"), { code: "40P01" })],
    ["Prisma's write-conflict code", Object.assign(new Error("x"), { code: "P2034" })],
    ["the server message", new Error("deadlock detected")],
    ["an adapter error in meta", Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "40P01" } } } })],
    ["a wrapped cause", new Error("outer", { cause: Object.assign(new Error("x"), { code: "40P01" }) })],
  ])("recognizes %s", (_name, error) => expect(isDeadlock(error)).toBe(true));
  it.each([[new Error("boom")], [{ code: "23505" }], [null], ["40P01"]])("ignores %j", (error) => expect(isDeadlock(error)).toBe(false));
});
