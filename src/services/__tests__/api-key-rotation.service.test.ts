import { beforeEach, describe, expect, it, vi } from "vitest";
import { rotateAgentKey } from "../api-key-rotation.service";

const { tx, broadcast } = vi.hoisted(() => ({
  tx: {
    $queryRaw: vi.fn(),
    apiKey: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    apiKeyRotationAudit: { create: vi.fn() },
  },
  broadcast: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } }));
vi.mock("@/lib/account-access-events", () => ({ publishAccountAccessChanged: broadcast }));

describe("rotateAgentKey eligibility and reporting", () => {
  const rotate = () => rotateAgentKey("company", "agent", "key");

  beforeEach(() => {
    vi.resetAllMocks();
    tx.$queryRaw.mockResolvedValueOnce([{ uuid: "agent" }]);
  });

  it.each([
    ["revoked", { revokedAt: new Date(0) }],
    ["expired", { expiresAt: new Date(0) }],
    ["past grace", { graceUntil: new Date(0) }],
    ["in grace", { graceUntil: new Date(Date.now() + 60_000) }],
  ])("does not issue a key when the presented key is %s", async (_label, state) => {
    tx.$queryRaw.mockResolvedValueOnce([{ expiresAt: null, revokedAt: null, graceUntil: null, ...state }]);
    expect(await rotate()).toBeNull();
    expect(tx.apiKey.create).not.toHaveBeenCalled();
    expect(tx.apiKey.updateMany).not.toHaveBeenCalled();
    expect(tx.apiKeyRotationAudit.create).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("does not return a replacement or publish an access change if auditing fails", async () => {
    tx.$queryRaw.mockResolvedValueOnce([{ name: "Daemon", expiresAt: null, revokedAt: null, graceUntil: null }]);
    tx.apiKey.create.mockResolvedValueOnce({ uuid: "new-key" });
    tx.apiKeyRotationAudit.create.mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(rotate()).rejects.toThrow("audit unavailable");
    expect(broadcast).not.toHaveBeenCalled();
  });
});
