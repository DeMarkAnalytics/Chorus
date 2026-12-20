import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";
vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/services/project-access.service", async () => {
  const actual = await vi.importActual<typeof import("@/services/project-access.service")>("@/services/project-access.service");
  const { accessMock } = await import("./design-test-kit");
  return { ...actual, ...accessMock };
});
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn(async () => ({})) }));

import { access, fakeProvider, resetWorld, user } from "./design-test-kit";

// The queries the services issue, run through the real Prisma engine on in-memory PostgreSQL.
describe("design links and snapshots against isolated in-memory PostgreSQL", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;

  beforeAll(async () => {
    database = new PGlite();
    const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
    for (const migration of migrations) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }
    directory = await mkdtemp(join(tmpdir(), "chorus-design-links-test-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function world(name: string) {
    resetWorld();
    fakeProvider();
    const company = await db.company.create({ data: { name } });
    const author = await db.user.create({ data: { companyUuid: company.uuid, oidcSub: name, email: `${name}@test.local`, name } });
    const project = await db.project.create({ data: { companyUuid: company.uuid, name: "p" } });
    const proposal = await db.proposal.create({
      data: { companyUuid: company.uuid, projectUuid: project.uuid, title: "t", inputType: "manual", inputUuids: [], createdByUuid: author.uuid, createdByType: "user" },
    });
    access.entities.set(`proposal:${proposal.uuid}`, project.uuid);
    await db.designPluginConfig.create({ data: { companyUuid: company.uuid, providerId: "fake", enabled: true, config: {}, updatedByUuid: author.uuid } });
    const actor = { ...user, companyUuid: company.uuid, actorUuid: author.uuid };
    return { companyUuid: company.uuid, projectUuid: project.uuid, proposalUuid: proposal.uuid, actor };
  }

  it("links, pins, lists with explicit selects and serves the image bytes", async () => {
    const w = await world("links");
    const { linkDesign, listLinks } = await import("../link.service");
    const { pinForProposal, refreshLink, getSnapshotImage, getSnapshot } = await import("../snapshot.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "https://fake-design.example/frame/f1/edit" });
    expect(linked).toMatchObject({ ok: true, link: { externalId: "f1", kind: "frame" } });
    if (!linked.ok) throw new Error("unreachable");

    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: true });
    expect(await pinForProposal(w.proposalUuid, "proposal_submit", { actorType: "user", actorUuid: w.actor.actorUuid })).toEqual({ pinned: 1, failed: 0 });
    expect(await pinForProposal(w.proposalUuid, "proposal_approve")).toEqual({ pinned: 1, failed: 0 });

    const [dto] = await listLinks(w.actor, { proposalUuid: w.proposalUuid });
    expect(dto.latestSnapshot).toMatchObject({ trigger: "proposal_approve", pinned: true });
    expect(dto.pinnedSnapshot).toMatchObject({ trigger: "proposal_approve", pinned: true, imageMime: "image/png" });
    expect(Object.keys(dto.pinnedSnapshot!).sort()).toEqual(["createdAt", "createdByUuid", "error", "imageMime", "imageUrl", "linkUuid", "pinned", "trigger", "uuid"]);
    expect(await db.designSnapshot.count({ where: { linkUuid: linked.link.uuid } })).toBe(3);

    const image = await getSnapshotImage(w.actor, dto.pinnedSnapshot!.uuid);
    expect(image.mime).toBe("image/png");
    expect(image.bytes.subarray(1, 4).toString()).toBe("PNG");
    const detail = await getSnapshot(w.actor, dto.pinnedSnapshot!.uuid);
    expect(detail.tokens).toMatchObject({ source: "f1" });
    expect(detail.code).toContain("data-design");
  });

  it("records provider failures as error rows that read back as the latest snapshot", async () => {
    const w = await world("failures");
    const { linkDesign, listLinks } = await import("../link.service");
    const { refreshLink } = await import("../snapshot.service");
    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "abc" });
    if (!linked.ok) throw new Error("unreachable");
    fakeProvider().setFailureMode("auth");
    expect(await refreshLink(w.actor, linked.link.uuid)).toMatchObject({ ok: false, code: "auth" });
    const [dto] = await listLinks(w.actor, { proposalUuid: w.proposalUuid });
    expect(dto.latestSnapshot).toMatchObject({ error: expect.stringMatching(/^auth: /), imageUrl: null });
    expect(dto.pinnedSnapshot).toBeNull();
  });

  it("unlinking removes the snapshots, and deleting a project removes its links and snapshots but no other project's", async () => {
    const w = await world("cleanup");
    const { linkDesign, unlinkDesign } = await import("../link.service");
    const { refreshLink } = await import("../snapshot.service");
    const { deleteProject } = await import("../../project.service");

    const other = await db.project.create({ data: { companyUuid: w.companyUuid, name: "other" } });
    const seedLink = async (projectUuid: string, externalId: string) => {
      const link = await db.designLink.create({ data: { companyUuid: w.companyUuid, projectUuid, proposalUuid: "x", providerId: "fake", externalId, kind: "file", createdByUuid: "u" } });
      await db.designSnapshot.create({ data: { linkUuid: link.uuid, trigger: "manual", createdByUuid: "u", image: Buffer.from("x"), imageMime: "image/png" } });
      return link.uuid;
    };

    const linked = await linkDesign(w.actor, { proposalUuid: w.proposalUuid, providerId: "fake", urlOrId: "gone" });
    if (!linked.ok) throw new Error("unreachable");
    await refreshLink(w.actor, linked.link.uuid);
    await unlinkDesign(w.actor, linked.link.uuid);
    expect(await db.designSnapshot.count({ where: { linkUuid: linked.link.uuid } })).toBe(0);

    await seedLink(w.projectUuid, "a");
    await seedLink(w.projectUuid, "b");
    const kept = await seedLink(other.uuid, "c");
    expect(await deleteProject(w.companyUuid, w.projectUuid)).toBe(true);
    expect(await db.designLink.count({ where: { projectUuid: w.projectUuid } })).toBe(0);
    expect((await db.designLink.findMany({ where: { companyUuid: w.companyUuid }, select: { uuid: true } })).map((l) => l.uuid)).toEqual([kept]);
    expect(await db.designSnapshot.count({ where: { link: { companyUuid: w.companyUuid } } })).toBe(1);
  });
});
