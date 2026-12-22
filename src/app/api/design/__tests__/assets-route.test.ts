import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getAuthContext = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth", () => ({ getAuthContext }));
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("@/services/design-plugins/__tests__/memory-prisma")).memoryPrisma }));
vi.mock("@/services/project-access.service", async () => (await import("@/services/design-plugins/__tests__/design-test-kit")).accessMock);
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));

import { access, customProvider, fakeProvider, PROJECT, readOnlyAgent, resetWorld, seedLink, user } from "@/services/design-plugins/__tests__/design-test-kit";
import { GET } from "../links/[uuid]/assets/route";

function assets(uuid: string) {
  return GET(new NextRequest(`http://localhost/api/design/links/${uuid}/assets`), { params: Promise.resolve({ uuid }) });
}

beforeEach(() => {
  resetWorld();
  fakeProvider();
  getAuthContext.mockResolvedValue(readOnlyAgent);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/design/links/[uuid]/assets", () => {
  it.each([readOnlyAgent, { ...user, designer: false }])("lists a file's frames for a $type with only read and viewer access", async (auth) => {
    getAuthContext.mockResolvedValue(auth);
    access.viewOnly.add(PROJECT);
    const response = await assets(seedLink().uuid);
    expect(response.status).toBe(200);
    expect((await response.json()).data.assets).toMatchObject([
      { providerId: "fake", kind: "frame", externalId: "abc/frame-1" },
      { providerId: "fake", kind: "frame", externalId: "abc/frame-2" },
    ]);
  });

  it("checks authentication, design permission, company and project before contacting a provider", async () => {
    const listAssets = vi.fn();
    customProvider({ listAssets });
    const { uuid } = seedLink();
    getAuthContext.mockResolvedValue(null);
    expect((await assets(uuid)).status).toBe(401);
    getAuthContext.mockResolvedValue({ ...readOnlyAgent, permissions: ["document:read"] });
    expect((await assets(uuid)).status).toBe(403);
    getAuthContext.mockResolvedValue(readOnlyAgent);
    expect((await assets(seedLink({ companyUuid: "other" }).uuid)).status).toBe(404);
    access.hidden.add(PROJECT);
    expect((await assets(uuid)).status).toBe(404);
    expect(listAssets).not.toHaveBeenCalled();
  });

  it("returns unsupported for a frame or a provider without listing support", async () => {
    const listAssets = vi.fn();
    customProvider({ listAssets });
    expect((await assets(seedLink({ kind: "frame" }).uuid)).status).toBe(422);
    expect(listAssets).not.toHaveBeenCalled();
    customProvider({ listAssets: undefined });
    const response = await assets(seedLink().uuid);
    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("DESIGN_UNSUPPORTED");
  });

  it.each(["javascript:alert(1)", "https://fake-design.example/doc?signature=private", "https://fake-design.example/doc#private"])(
    "omits provider URLs and private fields from listed frames (%s)", async (url) => {
      customProvider({ listAssets: async () => [{
        providerId: "fake", kind: "frame", externalId: "child", title: " Child ",
        url, embedGrant: "private",
      }] });
      const response = await assets(seedLink().uuid);
      expect((await response.json()).data.assets).toEqual([{ providerId: "fake", kind: "frame", externalId: "child", title: "Child" }]);
    },
  );
});
