// What a status action answers when the task's set waits.
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({ getTaskSetOfTask: vi.fn(), warn: vi.fn() }));
vi.mock("next-intl/server", () => ({ getTranslations: async (namespace: "tasks") => createTranslator({ locale: "en", messages: en, namespace }) }));
vi.mock("@/services/task-set-view.service", () => ({ getTaskSetOfTask: mocks.getTaskSetOfTask }));
vi.mock("@/lib/logger", () => ({ default: { warn: mocks.warn } }));

import { TaskSetWaitingError } from "@/services/task-set-waiting-error";
import type { AuthContext } from "@/types/auth";
import { setWaitingResult } from "../set-waiting-result";

const auth = { type: "user", companyUuid: "c1", actorUuid: "u1" } as AuthContext;
const TEXT = "This task can't start yet. Set 2 waits for earlier tasks or pull requests.";
const blocker = { uuid: "b1", title: "Other blocker", status: "open", assignee: null, sessionCheckin: null };
const block = { reason: "Waits for legal", waitingOn: null, until: null, pullRequest: null, since: "2026-12-24T08:00:00.000Z", setBy: null };
const refused = (over: object = {}) => new TaskSetWaitingError({ set: { uuid: "s2", position: 2, title: "App" }, tasks: [], pullRequests: [], blockers: [blocker], ...over } as never);
const taskSet = { idea: null, set: { position: 2 }, sets: [], hasStarted: false, waits: true };

beforeEach(() => vi.clearAllMocks());

describe("setWaitingResult", () => {
  it("answers the text, the task's other blockers and the set as the task panel shows it", async () => {
    mocks.getTaskSetOfTask.mockResolvedValue(taskSet);
    expect(await setWaitingResult(auth, "t2", refused())).toEqual({ success: false, error: TEXT, blocked: true, blockers: [blocker], setWaiting: taskSet });
    expect(mocks.getTaskSetOfTask).toHaveBeenCalledExactlyOnceWith(auth, "t2");
  });

  it("adds a manual block", async () => {
    mocks.getTaskSetOfTask.mockResolvedValue(taskSet);
    expect(await setWaitingResult(auth, "t2", refused({ block }))).toMatchObject({ blocked: true, block, setWaiting: taskSet });
  });

  it.each([["has no set any more", null], ["no longer waits", { ...taskSet, waits: false }]])("answers only the text when the task %s", async (_name, loaded) => {
    mocks.getTaskSetOfTask.mockResolvedValue(loaded);
    expect(await setWaitingResult(auth, "t2", refused())).toEqual({ success: false, error: TEXT });
  });

  it("answers only the text, and logs why, when the set can't be read", async () => {
    const err = new Error("Database is away");
    mocks.getTaskSetOfTask.mockRejectedValue(err);
    expect(await setWaitingResult(auth, "t2", refused())).toEqual({ success: false, error: TEXT });
    expect(mocks.warn).toHaveBeenCalledExactlyOnceWith({ err, taskUuid: "t2" }, expect.any(String));
  });
});
