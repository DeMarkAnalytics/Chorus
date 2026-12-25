import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalProviderModule } from "../provider";
import { applySettings } from "../settings";
import { boundCompany, defaultDmTarget } from "../targets";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const uuid = "853cb585-c09a-4f69-8dff-90cd212ef5dc";
const row = { uuid, title: "Inbox", companyUuid: "dm-company", projectUuid: "project", isDeploy: false };

function fixture(common: { companyUuid?: string; defaultDmEntity?: string }) {
  const findFirst = vi.fn(async ({ where }: { where: { companyUuid?: string } }) =>
    !where.companyUuid || where.companyUuid === row.companyUuid ? row : null);
  return {
    extension: { id: "alpha", declaration: { fields: [] }, commonSettings: () => common } as unknown as ExternalProviderModule,
    db: { task: { findFirst } } as unknown as Parameters<typeof boundCompany>[1],
  };
}

afterEach(() => { Reflect.deleteProperty(globalThis, "chorusExternalSettings"); });

describe("the workspace a provider is bound to", () => {
  it("is the deployment's own binding first", async () => {
    const { extension, db } = fixture({ companyUuid: "env-company", defaultDmEntity: `task:${uuid}` });
    expect(await boundCompany(extension, db)).toBe("env-company");
  });

  it("is else the workspace of the default DM entity", async () => {
    const { extension, db } = fixture({ defaultDmEntity: `task:${uuid}` });
    expect(await boundCompany(extension, db)).toBe("dm-company");
    expect(await defaultDmTarget(extension, db)).toMatchObject({ type: "task", uuid });
  });

  it("is never taken from the saved row alone", async () => {
    const { extension, db } = fixture({});
    applySettings("alpha", {}, "saved-company");
    expect(await boundCompany(extension, db)).toBeUndefined();
  });
});
