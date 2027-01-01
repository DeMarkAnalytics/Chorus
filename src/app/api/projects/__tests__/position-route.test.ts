import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fixture, auth, group, localMember, project } from "@/services/__tests__/project-group.fixture";

const requestAuth = vi.hoisted(() => ({ actor: null as any, permission: true }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/services/__tests__/project-group.fixture")).fixture.prisma }));
vi.mock("@/lib/event-bus", async () => ({ eventBus: (await import("@/services/__tests__/project-group.fixture")).events }));
vi.mock("@/lib/auth", () => ({
  getAuthContext: async () => requestAuth.actor,
  isUser: (a: any) => a.type === "user", isAgent: (a: any) => a.type === "agent",
  hasPermission: () => requestAuth.permission,
  checkAgentPermission: () => null,
}));
vi.mock("@/services/activity.service", () => ({ createActivityInTx: vi.fn(async () => ({ publish: vi.fn() })) }));
vi.mock("@/services/swarm-revocation.service", () => ({ revokeForExecutor: async () => ({ workerUuids: [], afterCommit: async () => {} }) }));
import { PATCH as position } from "@/app/api/projects/[uuid]/position/route";
import { PATCH as regroup } from "@/app/api/projects/[uuid]/group/route";

const patch = (handler: typeof position, suffix: string, uuid: string, body: unknown) =>
  handler(new NextRequest(`http://localhost/api/projects/${uuid}/${suffix}`, {
    method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  }), { params: Promise.resolve({ uuid }) });
const place = (uuid: string, body: unknown) => patch(position, "position", uuid, body);
const uuids = async (response: Response) => (await response.json()).data.projects.map((p: any) => p.uuid);
const add = (uuid: string, groupUuid: string | null, visibility = "public") => project(uuid, groupUuid, visibility);

beforeEach(() => { vi.clearAllMocks(); fixture.reset(); requestAuth.actor = auth("editor"); requestAuth.permission = true; group("g", "public"); group("t", "public"); });

describe("PATCH /api/projects/[uuid]/position", () => {
  it("lets an editor of a public project move it and returns the group's new order", async () => {
    add("a", "g"); add("b", "g");
    const response = await place("b", { afterProjectUuid: null });
    expect(response.status).toBe(200);
    expect(await uuids(response)).toEqual(["b", "a"]);
  });
  it("returns 403 to a caller without manage_project on the dragged project", async () => {
    add("a", "g"); add("secret", "g", "private"); localMember("secret", "viewer", "viewer");
    requestAuth.actor = auth("viewer");
    expect((await place("secret", { afterProjectUuid: "a" })).status).toBe(403);
    expect(fixture.writes).toEqual([]);
  });
  it("refuses an agent without project:write, and serves one with it", async () => {
    add("a", "g"); add("b", "g");
    requestAuth.actor = { type: "agent", companyUuid: "c", actorUuid: "agent", ownerUuid: "editor" };
    requestAuth.permission = false;
    expect((await place("b", { afterProjectUuid: null })).status).toBe(403);
    expect(fixture.writes).toEqual([]);
    requestAuth.permission = true;
    expect(await uuids(await place("b", { afterProjectUuid: null }))).toEqual(["b", "a"]);
  });
  it("rejects unauthenticated callers with 401", async () => {
    requestAuth.actor = null;
    expect((await place("a", { afterProjectUuid: null })).status).toBe(401);
  });
  it.each([[{}], [{ afterProjectUuid: "" }], [{ afterProjectUuid: 5 }], [null]])("rejects body %j with a validation error", async (body) => {
    add("a", "g");
    expect((await place("a", body)).status).toBe(422);
    expect(fixture.writes).toEqual([]);
  });
  it("maps a self-anchor to 400, and an unknown or foreign-group anchor to 404", async () => {
    add("a", "g"); add("x", "t");
    expect((await place("a", { afterProjectUuid: "a" })).status).toBe(400);
    expect((await place("a", { afterProjectUuid: "nope" })).status).toBe(404);
    expect((await place("a", { afterProjectUuid: "x" })).status).toBe(404);
  });
  it("answers 404 for an unknown dragged project", async () => {
    expect((await place("nope", { afterProjectUuid: null })).status).toBe(404);
  });
});

describe("PATCH /api/projects/[uuid]/group with afterProjectUuid", () => {
  const move = (uuid: string, body: unknown) => patch(regroup as typeof position, "group", uuid, body);
  it.each([0, 1])("places the project at that position in the target group, seeded %d ms apart", async (tick) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [uuid, groupUuid] of [["p", "g"], ["a", "t"], ["b", "t"]]) { add(uuid, groupUuid); vi.advanceTimersByTime(tick); }
    vi.useRealTimers();
    expect((await move("p", { groupUuid: "t", afterProjectUuid: "a" })).status).toBe(200);
    expect(fixture.state.project.filter((p) => p.groupUuid === "t").sort((x, y) => x.sortOrder - y.sortOrder).map((p) => p.uuid)).toEqual(["a", "p", "b"]);
  });
  it("places it first for a null anchor", async () => {
    add("p", "g"); add("a", "t");
    await move("p", { groupUuid: "t", afterProjectUuid: null });
    expect(fixture.state.project.find((p) => p.uuid === "p")!.sortOrder).toBe(0);
  });
  it("behaves as before when it is omitted: the project joins unpositioned", async () => {
    add("p", "g"); add("a", "t");
    fixture.state.project.find((p) => p.uuid === "p")!.sortOrder = 7;
    expect((await move("p", { groupUuid: "t" })).status).toBe(200);
    expect(fixture.state.project.find((p) => p.uuid === "p")).toMatchObject({ groupUuid: "t", sortOrder: null });
  });
  it.each([[""], [5]])("rejects afterProjectUuid %j with a validation error and moves nothing", async (after) => {
    add("p", "g");
    expect((await move("p", { groupUuid: "t", afterProjectUuid: after })).status).toBe(422);
    expect(fixture.state.project[0].groupUuid).toBe("g");
  });
  it("maps a bad anchor to 404 and 400 and moves nothing", async () => {
    add("p", "g"); add("x", "g");
    expect((await move("p", { groupUuid: "t", afterProjectUuid: "x" })).status).toBe(404);
    expect((await move("p", { groupUuid: "t", afterProjectUuid: "p" })).status).toBe(400);
    expect(fixture.state.project.find((p) => p.uuid === "p")!.groupUuid).toBe("g");
  });
  it("still refuses a caller without manage_project", async () => {
    add("secret", "g", "private"); localMember("secret", "viewer", "viewer"); add("a", "t");
    requestAuth.actor = auth("viewer");
    expect((await move("secret", { groupUuid: "t", afterProjectUuid: "a" })).status).toBe(403);
    expect(fixture.writes).toEqual([]);
  });
});
