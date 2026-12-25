import { describe, expect, it } from "vitest";
import { createWakeContext, parseWakeContext } from "@/services/daemon-wake-context";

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

  it("refuses a row that is not an agent's notification", () => {
    expect(createWakeContext({ ...row, recipientType: "user" })).toBeNull();
    expect(createWakeContext({ ...row, approvalRequestUuid: 7 })).toBeNull();
    expect(parseWakeContext({ version: 1, notificationUuid: "other", notification: row })).toBeNull();
  });
});
