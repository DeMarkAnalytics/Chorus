import { describe, expect, it, vi } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/event-bus", () => ({ eventBus: { emitPresence: vi.fn() } }));
vi.mock("@/mcp/tools/project-access", () => ({
  authorizeToolProjectAccess: vi.fn(async () => []),
  McpResourceNotFoundError: class extends Error {},
}));

import { enablePresence } from "@/mcp/tools/presence";
import { OpenQuestionRoundError } from "@/services/question-round-gate";
import { ApiError } from "@/lib/api-handler";

type Handler = (params: Record<string, unknown>, extra: unknown) => Promise<unknown>;

function register(handler: Handler): Handler {
  let wrapped: Handler | undefined;
  const server = { registerTool: (_name: string, _config: unknown, h: Handler) => { wrapped = h; } } as unknown as McpServer;
  enablePresence(server, { type: "agent", companyUuid: "c", actorUuid: "a", roles: ["developer"] } as never);
  server.registerTool("chorus_submit_for_verify", {} as never, handler as never);
  return wrapped!;
}

describe("presence wrapper and OpenQuestionRoundError", () => {
  it("returns a structured tool error carrying the code and round UUID", async () => {
    const wrapped = register(async () => { throw new OpenQuestionRoundError("round-1", "task", "task-1", 1); });
    const result = await wrapped({}, {}) as { isError: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      error: { code: "OPEN_QUESTION_ROUND", message: expect.stringContaining("round-1"), roundUuid: "round-1" },
    });
  });

  it("still propagates other errors", async () => {
    const other = new ApiError("BAD_REQUEST", "nope");
    const wrapped = register(async () => { throw other; });
    await expect(wrapped({}, {})).rejects.toBe(other);
  });
});
