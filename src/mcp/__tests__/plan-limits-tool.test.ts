import { describe, it, expect, beforeEach, vi } from "vitest";

const mockPlanLimitService = vi.hoisted(() => ({
  getAgentPlanLimitsForCaller: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/services/plan-limit.service", () => mockPlanLimitService);
vi.mock("@/services/project.service", () => ({}));
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/proposal.service", () => ({}));
vi.mock("@/services/activity.service", () => ({}));
vi.mock("@/services/session.service", () => ({}));
vi.mock("@/services/checkin.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/comment.service", () => ({}));
vi.mock("@/services/assignment.service", () => ({}));
vi.mock("@/services/notification.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/mention.service", () => ({}));
vi.mock("@/services/search.service", () => ({}));
vi.mock("@/services/agent.service", () => ({ getAgentByUuid: vi.fn() }));

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AgentAuthContext, AgentRole } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";
import { ROLE_PRESETS } from "@/lib/authz/presets";
import { createMcpServer } from "@/mcp/server";
import { registerAdminTools } from "@/mcp/tools/admin";
import {
  TOOL_COLLECTION_CLASSIFICATION,
} from "@/mcp/tools/collection-contract";
import { TOOL_PERMISSIONS, TOOL_PROJECT_ACCESS_OVERRIDES } from "@/mcp/tools/permission-map";

const TOOL = "chorus_get_agent_plan_limits";
const AGENT_UUID = "6f1f0d3e-7b2c-4c55-9e10-3f4a5b6c7d8e";

function makeAuth(roles: AgentRole[], permissions: Permission[], ownerUuid: string | undefined = "owner-1"): AgentAuthContext {
  return { type: "agent", companyUuid: "co-1", actorUuid: "agent-1", agentName: "Tester", roles, permissions, ownerUuid };
}

async function connect(auth: AgentAuthContext) {
  const server = createMcpServer(auth);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "plan-limits-test", version: "0.0.1" }, { capabilities: {} });
  await client.connect(clientTransport);
  return client;
}

async function listed(auth: AgentAuthContext): Promise<boolean> {
  const client = await connect(auth);
  return (await client.listTools()).tools.some((t) => t.name === TOOL);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("chorus_get_agent_plan_limits registration (real createMcpServer path)", () => {
  it("is listed for an admin_agent preset without throwing", async () => {
    expect(await listed(makeAuth(["admin_agent"], [...ROLE_PRESETS.admin_agent]))).toBe(true);
  });

  it("is listed for a pm_agent preset without throwing", async () => {
    expect(await listed(makeAuth(["pm_agent"], [...ROLE_PRESETS.pm_agent]))).toBe(true);
  });

  it("is listed for the legacy unsuffixed pm and admin roles", async () => {
    expect(await listed(makeAuth(["pm"], [...ROLE_PRESETS.pm_agent]))).toBe(true);
    expect(await listed(makeAuth(["admin"], [...ROLE_PRESETS.admin_agent]))).toBe(true);
  });

  it("is not listed for a developer_agent preset", async () => {
    expect(await listed(makeAuth(["developer_agent"], [...ROLE_PRESETS.developer_agent]))).toBe(false);
  });

  it("is not listed for a developer agent with custom permission bits such as proposal:write", async () => {
    const permissions = [...ROLE_PRESETS.developer_agent, "proposal:write" as Permission];
    expect(await listed(makeAuth(["developer_agent"], permissions))).toBe(false);
  });

  it("is not listed for an agent with admin-level permissions but no admin or PM role", async () => {
    expect(await listed(makeAuth([], [...ROLE_PRESETS.admin_agent]))).toBe(false);
  });
});

describe("chorus_get_agent_plan_limits registration tables", () => {
  it("has a company-scope access override and a non-collection classification, and no TOOL_PERMISSIONS entry", () => {
    expect(TOOL_PROJECT_ACCESS_OVERRIDES[TOOL]).toEqual({ scope: "company" });
    expect(TOOL_COLLECTION_CLASSIFICATION[TOOL]).toBe("non-collection");
    expect(Object.keys(TOOL_PERMISSIONS)).not.toContain(TOOL);
  });
});

describe("chorus_get_agent_plan_limits handler", () => {
  it("returns the service result scoped to the caller's company and owner", async () => {
    const result = { generatedAt: "2026-12-21T00:00:00.000Z", agents: [{ uuid: AGENT_UUID, name: "a", readings: [] }] };
    mockPlanLimitService.getAgentPlanLimitsForCaller.mockResolvedValue(result);
    const client = await connect(makeAuth(["admin_agent"], [...ROLE_PRESETS.admin_agent]));

    const res = await client.callTool({ name: TOOL, arguments: { agentUuid: AGENT_UUID } });

    expect(res.isError).toBeFalsy();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0].text)).toEqual(result);
    expect(mockPlanLimitService.getAgentPlanLimitsForCaller).toHaveBeenCalledWith({
      companyUuid: "co-1",
      ownerUuid: "owner-1",
      agentUuid: AGENT_UUID,
    });
  });

  it("returns the same not-found tool error for any notFound result", async () => {
    mockPlanLimitService.getAgentPlanLimitsForCaller.mockResolvedValue({ notFound: true });
    const client = await connect(makeAuth(["pm_agent"], [...ROLE_PRESETS.pm_agent]));

    const res = await client.callTool({ name: TOOL, arguments: { agentUuid: AGENT_UUID } });

    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0].text).toBe("Agent not found");
  });

  it("rejects a non-uuid agentUuid", async () => {
    const client = await connect(makeAuth(["admin_agent"], [...ROLE_PRESETS.admin_agent]));
    const res = await client.callTool({ name: TOOL, arguments: { agentUuid: "not-a-uuid" } });
    expect(res.isError).toBe(true);
    expect(mockPlanLimitService.getAgentPlanLimitsForCaller).not.toHaveBeenCalled();
  });

  it("returns forbidden, without reading the service, when called with non-qualifying auth", async () => {
    type Handler = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
    const handlers = new Map<string, Handler>();
    const server = { registerTool: (name: string, _config: unknown, handler: Handler) => void handlers.set(name, handler) };
    const auth = makeAuth(["admin_agent"], [...ROLE_PRESETS.admin_agent]);
    registerAdminTools(server as never, auth);
    const handler = handlers.get(TOOL)!;

    auth.roles = ["developer_agent"];
    const res = await handler({});

    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/^Forbidden/);
    expect(mockPlanLimitService.getAgentPlanLimitsForCaller).not.toHaveBeenCalled();
  });
});
