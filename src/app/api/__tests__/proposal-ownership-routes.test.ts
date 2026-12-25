import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), getProposal: vi.fn(), reject: vi.fn(), revoke: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(),
  getAuthContext: mocks.auth,
}));
vi.mock("@/services/proposal.service", () => ({
  getProposalByUuid: mocks.getProposal,
  rejectProposal: mocks.reject,
  revokeProposal: mocks.revoke,
}));
vi.mock("@/services/project-access.service", () => ({ requireEntityAccess: mocks.access }));

import { POST as reject } from "@/app/api/proposals/[uuid]/reject/route";
import { POST as revoke } from "@/app/api/proposals/[uuid]/revoke/route";

const actor = (type: string, actorUuid: string, ...permissions: string[]) =>
  ({ type, companyUuid: "company", actorUuid, permissions, roles: [] });
const routes = [
  { name: "reject", status: "pending", post: reject, service: mocks.reject },
  { name: "revoke", status: "approved", post: revoke, service: mocks.revoke },
];

describe.each(routes)("REST proposal $name ownership", ({ name, status, post, service }) => {
  const send = () => post(new NextRequest(`http://localhost/api/proposals/proposal/${name}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviewNote: "why" }),
  }), { params: Promise.resolve({ uuid: "proposal" }) });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getProposal.mockResolvedValue({ uuid: "proposal", status, createdByUuid: "author" });
    service.mockResolvedValue({});
  });

  it("refuses an agent without proposal:admin on a proposal it did not create", async () => {
    mocks.auth.mockResolvedValue(actor("agent", "other", "proposal:write"));
    const response = await send();
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toBe(`You can only ${name} your own proposals`);
    expect(service).not.toHaveBeenCalled();
  });

  it.each([
    ["its author with proposal:write", actor("agent", "author", "proposal:write")],
    ["another agent with proposal:admin", actor("agent", "other", "proposal:write", "proposal:admin")],
    ["a person who did not create it", actor("user", "person")],
  ])("still allows %s", async (_label, auth) => {
    mocks.auth.mockResolvedValue(auth);
    expect((await send()).status).toBe(200);
    const args = name === "reject"
      ? ["proposal", auth.actorUuid, "why", auth]
      : ["proposal", "company", auth.actorUuid, "why", auth];
    expect(service).toHaveBeenCalledWith(...args);
  });
});
