import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), getProposal: vi.fn(), revoke: vi.fn() }));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(),
  getAuthContext: mocks.auth,
}));
vi.mock("@/services/proposal.service", () => ({
  getProposalByUuid: mocks.getProposal,
  revokeProposal: mocks.revoke,
}));
vi.mock("@/services/project-access.service", () => ({ requireEntityAccess: mocks.access }));

import { POST } from "@/app/api/proposals/[uuid]/revoke/route";

const actor = (type: string, actorUuid: string, ...permissions: string[]) =>
  ({ type, companyUuid: "company", actorUuid, permissions, roles: [] });
const revoke = () => POST(new NextRequest("http://localhost/api/proposals/proposal/revoke", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviewNote: "why" }),
}), { params: Promise.resolve({ uuid: "proposal" }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getProposal.mockResolvedValue({ uuid: "proposal", status: "approved", createdByUuid: "author" });
  mocks.revoke.mockResolvedValue({ proposalUuid: "proposal", closedTasks: [], deletedDocuments: [] });
});

describe("REST proposal revoke", () => {
  it("refuses an agent without proposal:admin on a proposal it did not create", async () => {
    mocks.auth.mockResolvedValue(actor("agent", "other", "proposal:write"));
    const response = await revoke();
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toBe("You can only revoke your own proposals");
    expect(mocks.revoke).not.toHaveBeenCalled();
  });

  it.each([
    ["its author with proposal:write", actor("agent", "author", "proposal:write")],
    ["another agent with proposal:admin", actor("agent", "other", "proposal:write", "proposal:admin")],
    ["a person who did not create it", actor("user", "person")],
  ])("still allows %s", async (_label, auth) => {
    mocks.auth.mockResolvedValue(auth);
    expect((await revoke()).status).toBe(200);
    expect(mocks.revoke).toHaveBeenCalledWith("proposal", "company", auth.actorUuid, "why", auth);
  });
});
