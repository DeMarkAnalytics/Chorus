import { describe, expect, it } from "vitest";
import { createWakeContext, parseWakeContext, withDelivery } from "@/services/daemon-wake-context";

const row = {
  uuid: "notification-1", action: "mentioned", entityType: "task", entityUuid: "task-1",
  projectUuid: "project-1", projectName: "Project", recipientType: "agent", recipientUuid: "agent-1",
  message: "Olive answered your approval request", entityTitle: "Task", actorType: "user", actorUuid: "user-1",
  actorName: "Olive", instructionText: null,
};

describe("daemon wake context", () => {
  it("carries the approval request of an answer to the daemon", () => {
    const context = createWakeContext({ ...row, approvalRequestUuid: "request-1", readAt: null });
    expect(context).toEqual({
      version: 1, notificationUuid: "notification-1", notification: { ...row, approvalRequestUuid: "request-1" },
    });
    // The stored context is read back through the same schema before every delivery.
    expect(parseWakeContext(JSON.parse(JSON.stringify(context)))).toEqual(context);
  });

  it.each([null, undefined, ""])("leaves the field out for a wake without a request (%s)", (approvalRequestUuid) => {
    const context = createWakeContext({ ...row, approvalRequestUuid });
    expect(context).toEqual({ version: 1, notificationUuid: "notification-1", notification: row });
    expect(context?.notification).not.toHaveProperty("approvalRequestUuid");
  });

  it("still reads a context stored before the field existed", () => {
    const stored = { version: 1, notificationUuid: "notification-1", notification: row };
    expect(parseWakeContext(stored)).toEqual(stored);
  });

  describe("delivery", () => {
    const delivery = {
      mode: "idea_branch" as const, branch: "idea/3f9c2a1b-csv-export", taskBranch: "chorus-task/task-1",
      repositories: [
        { repository: "acme/web", target: "idea_branch" as const, pullRequestUrl: "https://github.com/acme/web/pull/1", status: "draft" },
        { repository: "acme/api", target: "own_pr" as const, pullRequestUrl: "https://github.com/acme/api/pull/7", status: "merged" },
        { repository: "acme/docs", target: "idea_branch" as const, pullRequestUrl: null, status: null },
      ],
    };
    const plain = createWakeContext(row)!;

    it("is stored with the notification and read back", () => {
      const context = withDelivery(plain, delivery);
      expect(context).toEqual({ version: 1, notificationUuid: "notification-1", notification: { ...row, delivery } });
      expect(parseWakeContext(JSON.parse(JSON.stringify(context)))).toEqual(context);
      // A wake for a whole idea names no temporary branch.
      const forIdea = withDelivery(plain, { ...delivery, taskBranch: null });
      expect(parseWakeContext(JSON.parse(JSON.stringify(forIdea)))).toEqual(forIdea);
    });

    it("leaves the context as it was without one", () => {
      expect(withDelivery(plain, null)).toBe(plain);
      expect(plain.notification).not.toHaveProperty("delivery");
      expect(parseWakeContext(JSON.parse(JSON.stringify(plain)))).toEqual(plain);
    });

    it("never comes from the notification row", () => {
      expect(createWakeContext({ ...row, delivery })).toEqual(plain);
    });

    it.each([
      { mode: "own_pr" },
      { ...delivery, branch: "" },
      { ...delivery, repositories: [{ repository: "acme/web", target: "elsewhere", pullRequestUrl: null, status: null }] },
      "idea/3f9c2a1b-csv-export",
    ])("drops a value it can't read and keeps the wake (%j)", (unreadable) => {
      expect(parseWakeContext({ ...plain, notification: { ...row, delivery: unreadable } })).toEqual(plain);
    });
  });

  it("refuses a row that is not an agent's notification", () => {
    expect(createWakeContext({ ...row, recipientType: "user" })).toBeNull();
    expect(createWakeContext({ ...row, approvalRequestUuid: 7 })).toBeNull();
    expect(parseWakeContext({ version: 1, notificationUuid: "other", notification: row })).toBeNull();
  });
});
