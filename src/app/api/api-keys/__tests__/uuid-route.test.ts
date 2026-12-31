// DELETE /api/api-keys/[uuid]: only who may manage the key's agent may revoke it.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockGetApiKey = vi.hoisted(() => vi.fn());
const mockRevokeApiKey = vi.hoisted(() => vi.fn());
vi.mock("@/services/agent.service", () => ({ getApiKey: mockGetApiKey, revokeApiKey: mockRevokeApiKey }));
vi.mock("@/lib/auth", () => ({
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
  isUser: (auth: { type: string }) => auth?.type === "user",
}));

import { DELETE } from "@/app/api/api-keys/[uuid]/route";

const companyUuid = "company-1";
const userUuid = "user-1";
const keyUuid = "key-1";
const request = () => new NextRequest(new URL(`/api/api-keys/${keyUuid}`, "http://localhost:3000"), { method: "DELETE" });
const userAuth = { type: "user", companyUuid, actorUuid: userUuid };
const ctx = { params: Promise.resolve({ uuid: keyUuid }) };

beforeEach(() => {
  vi.clearAllMocks();
  mockGetAuthContext.mockResolvedValue(userAuth);
  mockGetApiKey.mockResolvedValue({ uuid: keyUuid, revokedAt: null });
});

describe("DELETE /api/api-keys/[uuid]", () => {
  it("revokes through the service with the requesting user", async () => {
    mockRevokeApiKey.mockResolvedValue({ uuid: keyUuid });
    const res = await DELETE(request(), ctx);
    expect(res.status).toBe(200);
    expect(mockRevokeApiKey).toHaveBeenCalledWith(userAuth, keyUuid);
  });

  it("returns 404 for a key the user may not manage and 400 for an already revoked one, without revoking", async () => {
    mockGetApiKey.mockResolvedValueOnce(null);
    expect((await DELETE(request(), ctx)).status).toBe(404);
    mockGetApiKey.mockResolvedValueOnce({ uuid: keyUuid, revokedAt: new Date() });
    expect((await DELETE(request(), ctx)).status).toBe(400);
    expect(mockRevokeApiKey).not.toHaveBeenCalled();
  });

  it("rejects non-user callers", async () => {
    mockGetAuthContext.mockResolvedValue({ type: "agent", companyUuid, actorUuid: "agent-1" });
    expect((await DELETE(request(), ctx)).status).toBe(403);
    expect(mockRevokeApiKey).not.toHaveBeenCalled();
  });
});
