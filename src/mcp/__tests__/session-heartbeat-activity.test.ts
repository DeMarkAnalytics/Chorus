import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

const session = vi.hoisted(() => ({
  getSession: vi.fn(),
  heartbeatSession: vi.fn(),
}));
vi.mock("@/services/session.service", () => session);

import { registerSessionTools } from "@/mcp/tools/session";
import type { AgentAuthContext } from "@/types/auth";

type Handler = (params: Record<string, unknown>) => Promise<{
  content: Array<{ text: string }>;
  isError?: boolean;
}>;

const handlers: Record<string, Handler> = {};
const schemas: Record<string, z.ZodType> = {};
const server = {
  registerTool: (name: string, config: { inputSchema: z.ZodType }, handler: Handler) => {
    schemas[name] = config.inputSchema;
    handlers[name] = handler;
  },
};
const auth = {
  type: "agent",
  companyUuid: "company-1",
  actorUuid: "agent-1",
  roles: ["developer"],
} as AgentAuthContext;

async function heartbeat(params: Record<string, unknown>) {
  const parsed = schemas.chorus_session_heartbeat.parse(params) as Record<string, unknown>;
  return handlers.chorus_session_heartbeat(parsed);
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.keys(handlers).forEach((key) => delete handlers[key]);
  registerSessionTools(server as never, auth);
  session.getSession.mockResolvedValue({ uuid: "s-1", agentUuid: "agent-1" });
});

describe("chorus_session_heartbeat reported activity", () => {
  it("stays a plain heartbeat when no activity is given", async () => {
    const res = await heartbeat({ sessionUuid: "s-1" });
    expect(res.isError).toBeUndefined();
    expect(session.heartbeatSession).toHaveBeenCalledWith("company-1", "s-1", undefined);
  });

  it("passes a reported activity through", async () => {
    await heartbeat({ sessionUuid: "s-1", activity: "waiting", waitingOn: "human", activityReason: "review" });
    expect(session.heartbeatSession).toHaveBeenCalledWith("company-1", "s-1", {
      activity: "waiting",
      waitingOn: "human",
      reason: "review",
    });
  });

  it("rejects an unknown activity or waitingOn", () => {
    expect(() => schemas.chorus_session_heartbeat.parse({ sessionUuid: "s-1", activity: "napping" })).toThrow();
    expect(() =>
      schemas.chorus_session_heartbeat.parse({ sessionUuid: "s-1", activity: "waiting", waitingOn: "cat" }),
    ).toThrow();
  });

  it("rejects waitingOn or a reason without an activity", async () => {
    expect((await heartbeat({ sessionUuid: "s-1", waitingOn: "machine" })).isError).toBe(true);
    expect((await heartbeat({ sessionUuid: "s-1", activityReason: "ci" })).isError).toBe(true);
    expect(session.heartbeatSession).not.toHaveBeenCalled();
  });

  it("clears the report with clearActivity", async () => {
    await heartbeat({ sessionUuid: "s-1", clearActivity: true });
    expect(session.heartbeatSession).toHaveBeenCalledWith("company-1", "s-1", null);
  });

  it("rejects clearActivity together with an activity", async () => {
    const res = await heartbeat({ sessionUuid: "s-1", clearActivity: true, activity: "working" });
    expect(res.isError).toBe(true);
    expect(session.heartbeatSession).not.toHaveBeenCalled();
  });

  it("refuses another agent's session", async () => {
    session.getSession.mockResolvedValue({ uuid: "s-1", agentUuid: "agent-2" });
    const res = await heartbeat({ sessionUuid: "s-1", activity: "working" });
    expect(res.isError).toBe(true);
    expect(session.heartbeatSession).not.toHaveBeenCalled();
  });
});
