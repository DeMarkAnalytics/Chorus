import { randomBytes } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../../generated/prisma/client";

vi.mock("@/generated/prisma/client", async () => import("../../../generated/prisma/client"));
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

import { approveProposal } from "@/services/proposal.service";
import type { ShownDesigns } from "../design-check.service";
import { listLinks } from "../link.service";
import { pinForProposal, SNAPSHOT_LIMITS } from "../snapshot.service";
import { createWorld, lockOf, overlapCalls, type World } from "./design-database-kit";
import { designCheckKit, picture } from "./design-check-kit";
import { resetWorld } from "./design-test-kit";

const url = process.env.RESEARCH_DATABASE_URL;
// Per process, so lock waits of a parallel run are not counted.
const APP = `design-approval-${process.pid}`;
const COPIES = ({ sql }: { sql: string }) => sql.includes('INSERT INTO "DesignSnapshot"');

// Needs two real connections, and pictures of real size: the in-memory database gives neither.
describe.skipIf(!url)("approvals of proposals with designs, on PostgreSQL", () => {
  let pool: pg.Pool;
  let db: PrismaClient;
  const companies: string[] = [];

  beforeAll(() => {
    pool = new pg.Pool({ connectionString: url, max: 5, application_name: APP });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
  });
  afterAll(async () => {
    const where = { companyUuid: { in: companies } };
    await db.designSnapshot.deleteMany({ where: { link: where } });
    for (const table of ["activity", "designLink", "task", "document", "proposal", "idea", "projectMember", "project", "designPluginConfig", "agent", "user"] as const) {
      await (db[table] as typeof db.task).deleteMany({ where });
    }
    await db.company.deleteMany({ where: { uuid: { in: companies } } });
    await db?.$disconnect();
    await pool?.end();
  });
  afterEach(() => { state.db = db; });

  const use = (client: unknown) => { state.db = client; };
  const world = async () => {
    resetWorld();
    const w = await createWorld(db);
    companies.push(w.companyUuid);
    return { w, kit: designCheckKit(db, w) };
  };
  const approve = (w: World, proposalUuid: string, designs?: ShownDesigns) =>
    approveProposal(proposalUuid, w.companyUuid, w.person.actorUuid, null, "user", { ...w.person }, designs);
  const approvalCopies = (proposalUuid: string) =>
    db.designSnapshot.findMany({ where: { trigger: "proposal_approve", link: { proposalUuid } }, select: { pinned: true } });

  it("a picture of the submission that is stored while the approval commits is not pinned, and the approved one stays", async () => {
    const { w, kit } = await world();
    const { proposalUuid, links } = await kit.pending("doc/a");
    // The approval holds the lock of the links. The late picture waits for it, then finds the proposal approved.
    const [approval, late] = await overlapCalls(db, APP, use, () => approve(w, proposalUuid), { after: lockOf("DesignLink") }, async () => {
      kit.save("doc", { "doc/a": picture("drawn late") });
      return pinForProposal(proposalUuid, kit.by);
    });
    expect(approval).toHaveProperty("value.status", "approved");
    expect(late).toEqual({ value: { pinned: 0, failed: 0 } });
    expect(await kit.approved(proposalUuid)).toEqual({ [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture doc/a" } });
    expect(await db.designSnapshot.findMany({ where: { linkUuid: links["doc/a"], trigger: "proposal_submit" }, orderBy: { createdAt: "asc" }, select: { pinned: true } }))
      .toEqual([{ pinned: true }, { pinned: false }]);
    // The late picture is the newest row, and the approved one is still what a builder reads.
    const [link] = await listLinks(w.person, { proposalUuid });
    expect(link.pinnedSnapshot).toMatchObject({ trigger: "proposal_approve" });
  });

  it("of two approvals at once, one approves, and the other is refused and leaves no copies", async () => {
    const { w, kit } = await world();
    const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
    kit.save("doc", { "doc/a": picture("a, edited") });
    const shown = kit.shown(await kit.check(proposalUuid));

    const [first, second] = await overlapCalls(db, APP, use, () => approve(w, proposalUuid, shown), { after: COPIES }, () => approve(w, proposalUuid, shown));
    expect(second).toHaveProperty("value.status", "approved");
    expect(first).toMatchObject({ error: { code: "CONFLICT", status: 409 } });
    expect(await approvalCopies(proposalUuid)).toEqual([{ pinned: true }, { pinned: true }]);
    expect(await kit.approved(proposalUuid)).toEqual({
      [links["doc/a"]]: { trigger: "proposal_approve", picture: "picture a, edited" },
      [links["doc/b"]]: { trigger: "proposal_approve", picture: "picture doc/b" },
    });
  });

  it("a design that is unlinked while the approval waits for its transaction refuses it, and leaves no copies", async () => {
    const { w, kit } = await world();
    const { proposalUuid, links } = await kit.pending("doc/a", "doc/b");
    const [approval, unlinked] = await overlapCalls(db, APP, use, () => approve(w, proposalUuid), { after: COPIES }, () => kit.unlink(links["doc/b"]));
    expect(unlinked).not.toHaveProperty("error");
    expect(approval).toMatchObject({ error: { code: "DESIGN_CHANGED", status: 409 } });
    expect(kit.results((approval.error as { check: Parameters<typeof kit.results>[0] }).check)).toEqual({ [links["doc/a"]]: "same", [links["doc/b"]]: "removed" });
    expect(await kit.status(proposalUuid)).toBe("pending");
    expect(await approvalCopies(proposalUuid)).toEqual([]);
  });

  it("50 designs at the size limit are approved within the time of the transaction", async () => {
    const { w, kit } = await world();
    const proposalUuid = await w.newProposal([await w.newIdea()]);
    await w.newFrameLinks(50, () => ({ proposalUuid }));
    const links = await db.designLink.findMany({ where: { proposalUuid }, select: { uuid: true, title: true, kind: true } });
    await db.proposal.update({ where: { uuid: proposalUuid }, data: {
      status: "pending", submittedAt: new Date(), submittedDesigns: links.map(({ uuid, title, kind }) => ({ linkUuid: uuid, title, kind })),
    } });
    // The pictures of the submission, at the version the design tool has now. Random bytes, so nothing is stored compressed.
    const bytes = randomBytes(SNAPSHOT_LIMITS.image);
    await db.$executeRaw`INSERT INTO "DesignSnapshot" ("uuid", "linkUuid", "trigger", "pinned", "sourceRevision", "sourceSavedAt", "imageMime", "image", "imageReduced", "createdByUuid", "createdAt")
      SELECT gen_random_uuid()::text, l."uuid", 'proposal_submit', true, 'fake-v1', timestamp '2026-01-01', 'image/png', ${bytes}, false, ${w.person.actorUuid},
        (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)
      FROM "DesignLink" l WHERE l."proposalUuid" = ${proposalUuid}`;
    const draw = vi.spyOn(kit.fake, "snapshot");

    const times = { start: performance.now(), copied: 0, end: 0 };
    state.db = db.$extends({ query: { $executeRaw: async ({ args, query }) => {
      const result = await query(args);
      if (COPIES({ sql: String((args as unknown as { sql?: string }).sql) })) times.copied = performance.now();
      return result;
    } } });
    const approved = await approve(w, proposalUuid);
    times.end = performance.now();

    expect(approved.status).toBe("approved");
    expect(draw).not.toHaveBeenCalled();
    expect(await db.designSnapshot.count({ where: { trigger: "proposal_approve", pinned: true, link: { proposalUuid } } })).toBe(50);
    const [{ bytes: stored }] = await db.$queryRaw<{ bytes: bigint }[]>`SELECT sum(octet_length(s."image")) AS bytes FROM "DesignSnapshot" s
      JOIN "DesignLink" l ON l."uuid" = s."linkUuid" WHERE l."proposalUuid" = ${proposalUuid} AND s."trigger" = 'proposal_approve'`;
    expect(Number(stored)).toBe(50 * SNAPSHOT_LIMITS.image);
    // The pictures are copied before the transaction, which then only marks them. Its limit is 15 seconds.
    expect(times.copied).toBeGreaterThan(0);
    expect(times.end - times.copied).toBeLessThan(15_000);
    if (process.env.DESIGN_APPROVAL_TIMES) {
      console.info(`50 designs of ${SNAPSHOT_LIMITS.image} bytes: check and copies ${Math.round(times.copied - times.start)} ms, transaction ${Math.round(times.end - times.copied)} ms`);
    }
  }, 180_000);
});
