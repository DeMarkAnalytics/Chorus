import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  denyEntity: vi.fn(async () => null),
  get: vi.fn(), answer: vi.fn(), skip: vi.fn(), verify: vi.fn(), ideaFindFirst: vi.fn(),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessProjectAccess: vi.fn(async () => null),
  denyUnlessEntityAccess: mocks.denyEntity,
  denyUnlessProjectOperation: vi.fn(async () => null),
}));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => ({ type: "user", companyUuid: "c", actorUuid: "u", email: "u@x" })),
}));
vi.mock("@/services/elaboration.service", () => ({
  getElaboration: mocks.get, answerElaboration: mocks.answer, skipElaboration: mocks.skip, verifyElaboration: mocks.verify,
}));
vi.mock("@/lib/prisma", () => ({ prisma: { idea: { findFirst: mocks.ideaFindFirst, findMany: vi.fn(), count: vi.fn() } } }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  getElaborationAction,
  submitElaborationAnswersAction,
  verifyElaborationAction,
  skipElaborationAction,
} from "../elaboration-actions";
import { getElaborationAction as getPanelElaborationAction } from "../../../dashboard/panels/actions";

const OBJ = { in: ["mine", "theirs"] } as never;
const ANSWER = { questionId: "q1", selectedOptionId: "a", customText: null };

describe("Idea elaboration actions refuse untyped arguments", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["get", () => getElaborationAction(OBJ)],
    ["panel get", () => getPanelElaborationAction(OBJ)],
    ["submit idea", () => submitElaborationAnswersAction(OBJ, "r1", [ANSWER])],
    ["submit round", () => submitElaborationAnswersAction("i1", OBJ, [ANSWER])],
    ["submit answers", () => submitElaborationAnswersAction("i1", "r1", [{ ...ANSWER, customText: OBJ }])],
    ["submit empty", () => submitElaborationAnswersAction("i1", "r1", [])],
    ["submit cap", () => submitElaborationAnswersAction("i1", "r1", Array.from({ length: 201 }, () => ANSWER))],
    ["verify", () => verifyElaborationAction(OBJ)],
    ["skip idea", () => skipElaborationAction(OBJ, "why")],
    ["skip reason", () => skipElaborationAction("i1", "x".repeat(2_001))],
  ])("%s is refused before any access check or service call", async (_name, act) => {
    expect(await act()).toEqual({ success: false, error: "Invalid arguments" });
    expect(mocks.denyEntity).not.toHaveBeenCalled();
    for (const fn of [mocks.get, mocks.answer, mocks.skip, mocks.verify, mocks.ideaFindFirst]) expect(fn).not.toHaveBeenCalled();
  });

  it("still accepts well-formed arguments", async () => {
    mocks.get.mockResolvedValue({ rounds: [] });
    expect(await getElaborationAction("i1")).toEqual({ success: true, data: { rounds: [] } });
    expect(mocks.get).toHaveBeenCalledWith({ companyUuid: "c", ideaUuid: "i1", includeStoredStatus: true });
  });
});
