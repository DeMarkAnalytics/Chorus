import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fixture, auth, group, groupMember, project } from "@/services/__tests__/project-group.fixture";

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
import { PATCH } from "@/app/api/project-groups/[uuid]/position/route";
import { GET as listGroups } from "@/app/api/project-groups/route";

function patch(uuid: string, body: unknown) {
  return PATCH(new NextRequest(`http://localhost/api/project-groups/${uuid}/position`, {
    method: "PATCH", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
  }), { params: Promise.resolve({ uuid }) });
}
const uuids = async (response: Response) => (await response.json()).data.groups.map((g: any) => g.uuid);
beforeEach(() => { vi.clearAllMocks(); fixture.reset(); requestAuth.actor = auth("editor"); requestAuth.permission = true; });

describe("PATCH /api/project-groups/[uuid]/position", () => {
  it("lets a user who can manage the group move it, and GET lists the new order", async () => {
    group("a", "public"); group("b", "public");
    const response = await patch("b", { afterGroupUuid: null });
    expect(response.status).toBe(200);
    expect(await uuids(response)).toEqual(["b", "a"]);
    expect(await uuids(await listGroups(new NextRequest("http://localhost/api/project-groups"), { params: Promise.resolve({}) }))).toEqual(["b", "a"]);
  });
  it("returns 403 to a caller without manage_group on the dragged group", async () => {
    group("a", "public"); group("p"); groupMember("p", "viewer", "viewer"); project("child", "p");
    requestAuth.actor = auth("viewer");
    expect((await patch("p", { afterGroupUuid: "a" })).status).toBe(403);
    expect(fixture.writes).toEqual([]);
  });
  it("refuses an agent without project:write", async () => {
    group("a", "public");
    requestAuth.actor = { type: "agent", companyUuid: "c", actorUuid: "agent", ownerUuid: "editor" };
    requestAuth.permission = false;
    expect((await patch("a", { afterGroupUuid: null })).status).toBe(403);
    expect(fixture.writes).toEqual([]);
  });
  it("lets an agent with project:write move a group its owner manages", async () => {
    group("a", "public"); group("b", "public");
    requestAuth.actor = { type: "agent", companyUuid: "c", actorUuid: "agent", ownerUuid: "editor" };
    expect(await uuids(await patch("b", { afterGroupUuid: null }))).toEqual(["b", "a"]);
  });
  it("rejects unauthenticated callers with 401", async () => {
    requestAuth.actor = null;
    expect((await patch("a", { afterGroupUuid: null })).status).toBe(401);
  });
  it.each([[{}], [{ afterGroupUuid: "" }], [{ afterGroupUuid: 5 }]])("rejects body %j with a validation error", async (body) => {
    group("a", "public");
    expect((await patch("a", body)).status).toBe(422);
    expect(fixture.writes).toEqual([]);
  });
  it("rejects a JSON null body with a validation error, not a 500", async () => {
    group("a", "public");
    expect((await patch("a", null)).status).toBe(422);
  });
  it("maps a self-anchor to 400 and an unknown anchor to 404", async () => {
    group("a", "public");
    expect((await patch("a", { afterGroupUuid: "a" })).status).toBe(400);
    expect((await patch("a", { afterGroupUuid: "nope" })).status).toBe(404);
  });
});
