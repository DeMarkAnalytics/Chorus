import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import type { AuthContext } from "@/types/auth";
import { proposalNeedsDesign } from "./design-gate.service";
import { countLinks } from "./link.service";

const log = logger.child({ module: "design-plugins" });

/** How the proposal page first draws its Designs section. The page passes both to the section as props, so nothing is fetched to decide them. */
export interface DesignsSectionStart {
  open: boolean;
  /** Linked designs of any kind. Null when the viewer may not read designs or the read failed: the header then shows no number. */
  count: number | null;
  /** When `count` was read, so the page can tell a newer reading from the one it already has. */
  readAt: number;
}

// A design can still be asked for until the proposal is decided.
const awaitsDesign = (status: string) => status === "draft" || status === "pending";

/** Open with a linked design, or while a draft or pending proposal still needs one. Closed when the number is unknown. */
export function designsSectionStartsOpen(count: number | null, status: string, needsDesign: boolean): boolean {
  if (count === null) return false;
  return count > 0 || (awaitsDesign(status) && needsDesign);
}

/** Never throws: a failed read starts the section closed, with no number, and the page still opens. */
export async function designsSectionStart(
  auth: AuthContext,
  project: { uuid: string; requireDesign: boolean },
  proposal: { uuid: string; status: string; inputType: string; inputUuids: unknown; designWaiver: unknown },
): Promise<DesignsSectionStart> {
  let count: number | null = null;
  try {
    count = await countLinks(auth, { proposalUuid: proposal.uuid });
  } catch (error) {
    // A refusal is expected for a viewer without design read. Anything else is worth a line in the log.
    if (!(error instanceof ApiError)) log.warn({ err: error, proposalUuid: proposal.uuid }, "Could not count the proposal's design links");
  }

  let needsDesign = false;
  // Only asked when it decides the answer: nothing linked, on a draft or pending proposal, in a project that requires designs.
  if (count === 0 && awaitsDesign(proposal.status) && project.requireDesign) {
    try {
      needsDesign = await proposalNeedsDesign({
        companyUuid: auth.companyUuid, projectUuid: project.uuid, inputType: proposal.inputType, inputUuids: proposal.inputUuids, waived: !!proposal.designWaiver,
      });
    } catch (error) {
      log.warn({ err: error, proposalUuid: proposal.uuid }, "Could not tell whether the proposal needs a design");
    }
  }
  return { open: designsSectionStartsOpen(count, proposal.status, needsDesign), count, readAt: Date.now() };
}
