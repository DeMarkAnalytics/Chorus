import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { startDatabase } from "../design-plugins/__tests__/design-database-kit";
import { getProjectResourceGraph } from "../resource-graph.service";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

let db: PrismaClient;
let stop: () => Promise<void>;
beforeAll(async () => {
  ({ db, stop } = await startDatabase());
  state.db = db;
}, 60_000);
afterAll(() => stop?.());

it("counts JSON arrays in PGlite and scopes the ordered result to the requested project and company", async () => {
  const { uuid: companyUuid } = await db.company.create({ data: { name: "Trail Guild" } });
  const { uuid: otherCompany } = await db.company.create({ data: { name: "Lake Guild" } });
  const createdByUuid = "fixture-owner";
  const { uuid: projectUuid } = await db.project.create({
    data: { companyUuid, name: "Trail Atlas", createdByUuid },
  });
  const { uuid: otherProject } = await db.project.create({
    data: { companyUuid, name: "Trail Journal", createdByUuid },
  });
  const proposal = (data: Partial<Prisma.ProposalUncheckedCreateInput>) => db.proposal.create({
    data: { companyUuid, projectUuid, createdByUuid, title: "Survey route", inputType: "idea", inputUuids: [], ...data },
  });

  await proposal({ uuid: "b", status: "pending", createdAt: new Date(1), taskDrafts: { malformed: true }, documentDrafts: [{ content: "Draft notes" }] });
  await proposal({ uuid: "a", status: "draft", createdAt: new Date(1), taskDrafts: [{ title: "Scout" }, { title: "Map" }] });
  await proposal({ uuid: "c", status: "approved", createdAt: new Date(2), taskDrafts: [{ title: "Existing draft" }] });
  await proposal({ uuid: "foreign-project", projectUuid: otherProject, taskDrafts: [{ title: "Other project" }] });
  await proposal({ uuid: "foreign-company", companyUuid: otherCompany, taskDrafts: [{ title: "Other company" }] });

  const { nodes } = await getProjectResourceGraph(companyUuid, projectUuid);
  expect(nodes.map(({ uuid, draftCounts }) => [uuid, draftCounts])).toEqual([
    ["a", { tasks: 2, documents: 0 }],
    ["b", { tasks: 0, documents: 1 }],
    ["c", undefined],
  ]);
});
