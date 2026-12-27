import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import { registerPublicTools } from "@/mcp/tools/public";

const recommend = vi.hoisted(() => vi.fn());
const reviewRequests = vi.hoisted(() => ({ requestReview: vi.fn(), ReviewRequestError: class ReviewRequestError extends Error {} }));
vi.mock("@/services/idea-team.service", () => ({ recommendIdeaTeamRole: recommend }));
vi.mock("@/services/review-request.service", () => reviewRequests);
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

type ToolHandler = (params: Record<string, unknown>) => Promise<unknown>;
const tools = new Map<string, { config: { description: string; inputSchema: z.ZodType }; handler: ToolHandler }>();
const auth: AgentAuthContext = {
  type: "agent", companyUuid: randomUUID(), actorUuid: randomUUID(), ownerUuid: randomUUID(),
  agentName: "Reviewer", roles: [], permissions: ["idea:read"],
};

beforeEach(() => {
  vi.clearAllMocks();
  tools.clear();
  registerPublicTools({ registerTool: (name: string, config: { description: string; inputSchema: z.ZodType }, handler: ToolHandler) => tools.set(name, { config, handler }) } as never, auth);
});

describe("chorus_recommend_team_agent review schema", () => {
  it.each(["idea", "proposal", "task"])("accepts and forwards the %s review target", async (targetType) => {
    const tool = tools.get("chorus_recommend_team_agent")!;
    const params = { ideaUuid: randomUUID(), role: "review", ...(targetType === "proposal" ? { proposalUuid: randomUUID() } : {}), ...(targetType === "task" ? { taskUuid: randomUUID() } : {}) };
    const parsed = tool.config.inputSchema.parse(params) as Record<string, unknown>;
    recommend.mockResolvedValue({ decision: "recommended", reason: "minimum_load" });
    await tool.handler(parsed);
    expect(recommend).toHaveBeenCalledWith(auth, params.ideaUuid, "review", params.taskUuid, params.proposalUuid);
    expect(tool.config.description).toContain("review");
  });

  it.each(["product", "development"])("retains the %s schema without targets", (role) => {
    expect(tools.get("chorus_recommend_team_agent")!.config.inputSchema.safeParse({ ideaUuid: randomUUID(), role }).success).toBe(true);
  });

  it("rejects invalid review proposal UUIDs", () => {
    expect(tools.get("chorus_recommend_team_agent")!.config.inputSchema.safeParse({ ideaUuid: randomUUID(), role: "review", proposalUuid: "invalid" }).success).toBe(false);
  });
});

describe("chorus_request_review schema", () => {
  const target = { targetType: "task", targetUuid: randomUUID() };
  const tool = () => tools.get("chorus_request_review")!;

  it("lets Chorus pick the reviewer when none is named, and returns its answer", async () => {
    const answer = { decision: "self_review", reason: "offline" };
    reviewRequests.requestReview.mockResolvedValue(answer);
    const result = await tool().handler(tool().config.inputSchema.parse({ ...target, round: 1 }) as Record<string, unknown>);
    expect(reviewRequests.requestReview).toHaveBeenCalledWith({
      companyUuid: auth.companyUuid, actorUuid: auth.actorUuid, auth, ...target, reviewerUuid: undefined, round: 1, note: undefined,
    });
    expect(result).toEqual({ content: [{ type: "text", text: JSON.stringify(answer, null, 2) }] });
    for (const word of ["self_review", "requested", "reviewerUuid", "ask a person"]) expect(tool().config.description).toContain(word);
  });

  it("passes a round above 3 on, so the refusal can say to ask a person", async () => {
    expect(tool().config.inputSchema.safeParse({ ...target, round: 4 }).success).toBe(true);
    reviewRequests.requestReview.mockRejectedValue(new reviewRequests.ReviewRequestError("round 4 is over the limit"));
    expect(await tool().handler({ ...target, round: 4 })).toEqual({
      content: [{ type: "text", text: "Review request rejected: round 4 is over the limit" }], isError: true,
    });
    reviewRequests.requestReview.mockRejectedValue(new Error("database down"));
    await expect(tool().handler({ ...target, round: 1 })).rejects.toThrow("database down");
  });

  it.each([0, 1.5, "2"])("rejects round %s", (round) => {
    expect(tool().config.inputSchema.safeParse({ ...target, round }).success).toBe(false);
  });
});
