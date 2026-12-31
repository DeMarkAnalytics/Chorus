import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), get: vi.fn(), update: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthContext: mocks.auth, isUser: (auth: { type: string }) => auth.type === "user" }));
vi.mock("@/services/user-preferences.service", () => ({ getUserPreferences: mocks.get, updateUserPreferences: mocks.update }));
import { GET, PATCH } from "../route";

const auth = { type: "user", actorUuid: "self", companyUuid: "tenant" };
const context = { params: Promise.resolve({}) };
const URL_ = "http://internal:8637/api/users/me/preferences";
function patch(body: unknown = { pixelViewFlat2d: true }, origin: string | null = "https://chorus.test") {
  return new NextRequest(URL_, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://chorus.test");
  mocks.auth.mockResolvedValue(auth);
  mocks.get.mockResolvedValue({ pixelViewFlat2d: false });
  mocks.update.mockImplementation(async (_auth, input) => input);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/users/me/preferences", () => {
  it("returns the caller's preferences (default isometric)", async () => {
    const response = await GET(new NextRequest(URL_), context);
    expect(await response.json()).toEqual({ success: true, data: { preferences: { pixelViewFlat2d: false } } });
    expect(mocks.get).toHaveBeenCalledWith(auth);
  });

  it("rejects anonymous and agent callers", async () => {
    mocks.auth.mockResolvedValueOnce(null);
    expect((await GET(new NextRequest(URL_), context)).status).toBe(401);
    mocks.auth.mockResolvedValueOnce({ type: "agent" });
    expect((await GET(new NextRequest(URL_), context)).status).toBe(403);
  });
});

describe("PATCH /api/users/me/preferences", () => {
  it("persists the switch for the authenticated user", async () => {
    const response = await PATCH(patch(), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { preferences: { pixelViewFlat2d: true } } });
    expect(mocks.update).toHaveBeenCalledWith(auth, { pixelViewFlat2d: true });
  });

  it.each([{}, null, [], { pixelViewFlat2d: "true" }, { pixelViewFlat2d: 1 }, { pixelViewFlat2d: true, userUuid: "other" }, "invalid-json"])(
    "rejects invalid body %j",
    async (body) => {
      expect((await PATCH(patch(body), context)).status).toBe(400);
      expect(mocks.update).not.toHaveBeenCalled();
    },
  );

  it.each([null, "https://attacker.test"])("rejects a missing or foreign Origin: %s", async (origin) => {
    expect((await PATCH(patch({ pixelViewFlat2d: true }, origin), context)).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(["localhost:8637", "chorus.test"])("reads the configured address only as http or https: %s", async (configured) => {
    vi.stubEnv("NEXTAUTH_URL", configured);
    expect((await PATCH(patch({ pixelViewFlat2d: true }, "null"), context)).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
    expect((await PATCH(patch({ pixelViewFlat2d: true }, "http://internal:8637"), context)).status).toBe(200);
  });

  it("rejects agent callers", async () => {
    mocks.auth.mockResolvedValueOnce({ type: "agent" });
    expect((await PATCH(patch(), context)).status).toBe(403);
  });
});
