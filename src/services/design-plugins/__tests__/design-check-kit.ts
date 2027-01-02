import { expect, vi } from "vitest";
import type { AuthContext } from "@/types/auth";
import type { PrismaClient } from "../../../generated/prisma/client";
import { rejectProposal, submitProposal } from "../../proposal.service";
import { checkDesigns, type CheckedDesign, type DesignCheck, type ShownDesigns } from "../design-check.service";
import { linkDesign, listLinks, unlinkDesign } from "../link.service";
import { getSnapshotImage } from "../snapshot.service";
import type { World } from "./design-database-kit";
import { fakeProvider } from "./design-test-kit";

/** The address of a frame of the fake design tool. The file of "doc/a" is "doc". */
export const frameAddress = (id: string) => `https://fake-design.example/frame/${encodeURIComponent(id)}/edit`;
export const picture = (text: string) => Buffer.from(`picture ${text}`);

/** Helpers for a proposal with linked designs of the fake design tool, on a real database. */
export function designCheckKit(db: PrismaClient, w: World) {
  let saves = 1;
  const by = { actorType: "user" as const, actorUuid: w.person.actorUuid };
  const fake = fakeProvider();

  const link = async (proposalUuid: string, id: string, auth: AuthContext = w.person) => {
    const linked = await linkDesign(auth, { proposalUuid, providerId: "fake", urlOrId: frameAddress(id) });
    if (!linked.ok) throw new Error(`link failed: ${linked.message}`);
    return linked.link.uuid;
  };
  const submitPictures = (proposalUuid: string) => db.designSnapshot.count({ where: { trigger: "proposal_submit", link: { proposalUuid } } });
  /** Submits and waits for the pictures of the submission, which are drawn after it. */
  const submit = async (proposalUuid: string, pictures?: number) => {
    const before = await submitPictures(proposalUuid);
    const expected = pictures ?? await db.designLink.count({ where: { proposalUuid } });
    await submitProposal(proposalUuid, w.companyUuid, by);
    await vi.waitFor(async () => expect(await submitPictures(proposalUuid)).toBe(before + expected), { timeout: 10_000 });
  };
  /** A draft proposal with one linked frame per ID, each with a picture of its own. */
  const draft = async (...ids: string[]) => {
    const proposalUuid = await w.newProposal([await w.newIdea()]);
    const links: Record<string, string> = {};
    for (const id of ids) {
      fake.setPicture(id, picture(id));
      links[id] = await link(proposalUuid, id);
    }
    return { proposalUuid, links };
  };
  /** A pending proposal whose submission pictures are stored. */
  const pending = async (...ids: string[]) => {
    const plan = await draft(...ids);
    await submit(plan.proposalUuid);
    return plan;
  };
  /** Saves a file of the design tool again: a new saved version for all its frames, with new pictures for some. */
  const save = (file: string, pictures: Record<string, Buffer | null> = {}, savedAt: Date | null = new Date()) => {
    fake.setFile(file, { revision: `saved-${++saves}`, savedAt });
    for (const [id, bytes] of Object.entries(pictures)) fake.setPicture(id, bytes);
  };
  const check = (proposalUuid: string, auth: AuthContext = w.person) => checkDesigns({ ...auth }, proposalUuid);
  /** The designs of a check by their link, with only the fields a test names. */
  const results = (found: DesignCheck) => Object.fromEntries(found.designs.map((design) => [design.linkUuid, design.result]));
  const bytesOf = async (snapshotUuid: string) => (await getSnapshotImage(w.person, snapshotUuid)).bytes.toString();
  /** What an approver who saw this check sends with the approval. */
  const shown = (found: { designs: Pick<CheckedDesign, "linkUuid" | "result" | "current">[] }, confirmed = true): ShownDesigns => ({
    seen: found.designs.map(({ linkUuid, result, current }) => ({ linkUuid, result, snapshotUuid: current?.snapshotUuid ?? null })), confirmed,
  });
  /** The approved picture of each link, as a builder reads it. */
  const approved = async (proposalUuid: string) => Object.fromEntries(await Promise.all(
    (await listLinks(w.person, { proposalUuid })).map(async ({ uuid, pinnedSnapshot }) => [uuid, pinnedSnapshot && {
      trigger: pinnedSnapshot.trigger, picture: await bytesOf(pinnedSnapshot.uuid),
    }] as const),
  ));
  const stored = (proposalUuid: string, trigger: string) => db.designSnapshot.count({ where: { trigger, link: { proposalUuid } } });
  const status = async (uuid: string) => (await db.proposal.findUniqueOrThrow({ where: { uuid } })).status;
  const reject = (proposalUuid: string) => rejectProposal(proposalUuid, w.person.actorUuid, "redraw it", w.person);
  const unlink = (linkUuid: string) => unlinkDesign(w.person, linkUuid);

  return { fake, by, link, unlink, submit, draft, pending, save, check, results, bytesOf, shown, approved, stored, status, reject };
}
