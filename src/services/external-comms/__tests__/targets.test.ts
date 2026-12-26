import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExternalProviderModule } from "../provider";
import { applySettings, resetSettings } from "../settings";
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

afterEach(() => resetSettings("alpha"));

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

  it.each([
    ["the deployment's own binding", { companyUuid: "env-company" }, "saved-company", "env-company"],
    ["the workspace of the deployment's default DM entity", { defaultDmEntity: `task:${uuid}` }, "dm-company", "dm-company"],
    ["not that entity's workspace when the saved row is another one's", { defaultDmEntity: `task:${uuid}` }, "saved-company", undefined],
    ["nothing when the deployment names no workspace", {}, "saved-company", undefined],
  ])("is still %s when the saved settings cannot be read", async (_case, deployment, saved, bound) => {
    const { db } = fixture({});
    const extension = {
      id: "alpha", displayName: "Alpha", declaration: { fields: [] },
      commonSettings: (values: { unreadable?: boolean }) => {
        if (values.unreadable) throw new Error("Not readable");
        return deployment;
      },
    } as unknown as ExternalProviderModule;
    applySettings("alpha", { unreadable: true }, saved);
    expect(await boundCompany(extension, db)).toBe(bound);
  });

  it("is unknown when the deployment's own settings cannot be read either", async () => {
    const { db } = fixture({});
    const extension = {
      id: "alpha", displayName: "Alpha", declaration: { fields: [] }, commonSettings: () => { throw new Error("Not readable"); },
    } as unknown as ExternalProviderModule;
    applySettings("alpha", {}, "saved-company");
    await expect(boundCompany(extension, db)).rejects.toThrow("The settings of Alpha could not be read (Error)");
  });
});
