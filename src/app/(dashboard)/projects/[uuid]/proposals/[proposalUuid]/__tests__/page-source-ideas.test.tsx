// @vitest-environment jsdom
//
// What the real proposal page hands to the Source Ideas card for "Includes UI". Services and child components are stubbed.
// The viewer's right to set a mark is worked out per idea: an input idea can live in another project.

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { createTranslator } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  pageAccess: vi.fn(),
  getIdea: vi.fn(),
  getProjectAccess: vi.fn(),
  sourceIdeasCard: vi.fn(),
  translator: { t: null as unknown },
}));

vi.mock("next-intl/server", () => ({ getTranslations: async () => mocks.translator.t }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("../../../access-guard", () => ({ requireProjectPageAccess: mocks.pageAccess, requireEntityInProject: async () => {} }));
vi.mock("@/services/proposal.service", () => ({
  getProposal: async () => ({
    uuid: PROPOSAL, title: "Export wizard and audit log retention", description: null, status: "draft",
    inputType: "idea", inputUuids: [IDEA_HERE, IDEA_ELSEWHERE], documentDrafts: [], taskDrafts: [],
    createdBy: null, createdByType: "user", createdAt: "2026-06-20T00:00:00.000Z", updatedAt: "2026-06-20T00:00:00.000Z",
  }),
  getMaterializedEntities: async () => null,
}));
vi.mock("@/services/idea.service", () => ({ getIdea: mocks.getIdea }));
vi.mock("@/services/project-access.service", async (importOriginal) => ({
  levelAtLeast: (await importOriginal<typeof import("@/services/project-access.service")>()).levelAtLeast,
  filterRowsByProjectAccess: async (_auth: unknown, rows: unknown[]) => rows,
  getProjectAccess: mocks.getProjectAccess,
}));
vi.mock("@/services/question-round.service", () => ({ getQuestionState: async () => null }));
vi.mock("@/types/question-round", () => ({ openRoundNumber: () => null }));
vi.mock("@/services/design-plugins/design-gate.service", () => ({ designWaiverControls: async () => ({ canWaive: false, canUndo: false }) }));
vi.mock("@/services/design-plugins/permissions", () => ({ canWriteDesign: () => false }));
vi.mock("@/services/reference-artifact.service", () => ({ listReferences: async () => [] }));
vi.mock("@/services/comment.service", () => ({ batchCommentCounts: async () => ({}) }));
vi.mock("../../../dashboard/panels/utils", () => ({ normalizeNewlines: (text: string) => text }));
vi.mock("../source-ideas-card", () => ({ SourceIdeasCard: (props: unknown) => { mocks.sourceIdeasCard(props); return null; } }));
vi.mock("../proposal-actions", () => ({ ProposalActions: () => null }));
vi.mock("../proposal-editor", () => ({ ProposalEditor: () => null }));
vi.mock("../proposal-validation-checklist", () => ({ ProposalValidationChecklist: () => null }));
vi.mock("../discussion-drawer", () => ({ DiscussionDrawer: () => null }));
vi.mock("@/components/question-rounds-section", () => ({ QuestionRoundsSection: () => null }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => null }));
vi.mock("@/components/design-links/designs-panel", () => ({ DesignsPanel: () => null }));
vi.mock("@/components/design-links/design-waiver", () => ({ DesignWaiverNotice: () => null, NoDesignNeeded: () => null }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: () => null }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/components/user-identity-avatar", () => ({ UserIdentityAvatar: () => null }));
vi.mock("@/components/ui/agent-avatar", () => ({ AgentAvatar: () => null }));

import ProposalDetailPage from "../page";

const PROJECT = "00000000-0000-4000-8000-0000000000aa";
const OTHER_PROJECT = "00000000-0000-4000-8000-0000000000bb";
const PROPOSAL = "00000000-0000-4000-8000-0000000000cc";
const IDEA_HERE = "00000000-0000-4000-8000-000000000111";
const IDEA_ELSEWHERE = "00000000-0000-4000-8000-000000000222";
const auth = { type: "user", companyUuid: "company", actorUuid: "viewer" };

type Level = "none" | "viewer" | "editor" | "admin";
interface Setup { here: Level; elsewhere: Level; requireDesign?: boolean; elsewhereProject?: { uuid: string; name: string } | null }

/** Renders the page for a viewer with these rights on the two projects, and returns what the card was given. */
async function sourceIdeasProps({ here, elsewhere, requireDesign = true, elsewhereProject = { uuid: OTHER_PROJECT, name: "Finance" } }: Setup) {
  const levels: Record<string, Level> = { [PROJECT]: here, [OTHER_PROJECT]: elsewhere };
  mocks.pageAccess.mockResolvedValue({ auth, project: { uuid: PROJECT, requireDesign }, accessLevel: here });
  mocks.getProjectAccess.mockImplementation(async (_auth: unknown, projectUuid: string) => ({ project: { uuid: projectUuid }, level: levels[projectUuid] }));
  const ideas: Record<string, unknown> = {
    [IDEA_HERE]: { uuid: IDEA_HERE, title: "Export wizard", content: "a", status: "elaborated", assignee: null, createdAt: "2026-06-20T00:00:00.000Z",
      isContainer: false, includesUi: null, includesUiSetByType: null, project: { uuid: PROJECT, name: "Storefront" } },
    [IDEA_ELSEWHERE]: { uuid: IDEA_ELSEWHERE, title: "Audit log", content: "b", status: "elaborated", assignee: null, createdAt: "2026-06-20T00:00:00.000Z",
      isContainer: true, includesUi: false, includesUiSetByType: "agent", project: elsewhereProject },
  };
  mocks.getIdea.mockImplementation(async (_company: string, uuid: string) => ideas[uuid]);
  render(await ProposalDetailPage({ params: Promise.resolve({ uuid: PROJECT, proposalUuid: PROPOSAL }) }));
  expect(mocks.sourceIdeasCard).toHaveBeenCalledTimes(1);
  return mocks.sourceIdeasCard.mock.calls[0][0] as { requireDesign: boolean; ideas: { uuid: string; canSetUiMark: boolean; includesUi: boolean | null; includesUiSetByType: string | null }[] };
}
const rights = (props: Awaited<ReturnType<typeof sourceIdeasProps>>) => Object.fromEntries(props.ideas.map((idea) => [idea.uuid, idea.canSetUiMark]));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.translator.t = createTranslator({ locale: "en", messages: en });
});
afterEach(cleanup);

describe("proposal page: what the Source Ideas card gets for Includes UI", () => {
  it("lets an editor set the mark of ideas in this project", async () => {
    const props = await sourceIdeasProps({ here: "editor", elsewhere: "editor" });
    expect(rights(props)).toEqual({ [IDEA_HERE]: true, [IDEA_ELSEWHERE]: true });
  });

  it("uses the rights of the idea's own project, not this one: editor here, viewer there", async () => {
    const props = await sourceIdeasProps({ here: "editor", elsewhere: "viewer" });
    expect(rights(props)).toEqual({ [IDEA_HERE]: true, [IDEA_ELSEWHERE]: false });
    expect(mocks.getProjectAccess).toHaveBeenCalledWith(auth, OTHER_PROJECT);
  });

  it("uses the rights of the idea's own project, not this one: viewer here, admin there", async () => {
    const props = await sourceIdeasProps({ here: "viewer", elsewhere: "admin" });
    expect(rights(props)).toEqual({ [IDEA_HERE]: false, [IDEA_ELSEWHERE]: true });
  });

  // A guard only: the page's own filter (stubbed here to keep every row) drops an idea that has no project.
  it("would give no right for an idea without a project, if one got past the page's filter", async () => {
    const props = await sourceIdeasProps({ here: "admin", elsewhere: "admin", elsewhereProject: null });
    expect(rights(props)).toEqual({ [IDEA_HERE]: true, [IDEA_ELSEWHERE]: false });
  });

  it.each([true, false])("passes the setting of the proposal's project (%s) and each idea's mark", async (requireDesign) => {
    const props = await sourceIdeasProps({ here: "editor", elsewhere: "editor", requireDesign });
    expect(props.requireDesign).toBe(requireDesign);
    expect(props.ideas.map(({ uuid, includesUi, includesUiSetByType }) => ({ uuid, includesUi, includesUiSetByType }))).toEqual([
      { uuid: IDEA_HERE, includesUi: null, includesUiSetByType: null },
      { uuid: IDEA_ELSEWHERE, includesUi: false, includesUiSetByType: "agent" },
    ]);
  });

  // The second idea of the fixture became a theme after the proposal was made. The checklist still asks it for a mark.
  it("hands over an input idea that became a theme like any other idea", async () => {
    const props = await sourceIdeasProps({ here: "editor", elsewhere: "editor" });
    expect(props.ideas.find((idea) => idea.uuid === IDEA_ELSEWHERE)).toMatchObject({ includesUi: false, includesUiSetByType: "agent", canSetUiMark: true });
  });
});
