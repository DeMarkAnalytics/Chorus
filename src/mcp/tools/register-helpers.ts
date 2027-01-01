// src/mcp/tools/register-helpers.ts
// MCP tool registration helpers with permission gating (Tech Design §5.2)

import type { McpServer, ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { AnySchema, ZodRawShapeCompat } from "@modelcontextprotocol/sdk/server/zod-compat.js";
import type { AgentAuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";
import { isSwarmWorkerToolAllowed } from "@/lib/swarm-worker-guard";
import type { ApiError } from "@/lib/api-handler";

/** A refused change of the sets of tasks, as {error: {code, message, ...details}}, so that a caller can branch on the code. */
export const setRefusal = (error: ApiError) => ({
  content: [{
    type: "text" as const,
    text: JSON.stringify({ error: { code: error.code, message: error.message, ...(error.details && typeof error.details === "object" ? error.details : {}) } }),
  }],
  isError: true,
});

type ToolInputSchema = ZodRawShapeCompat | AnySchema | undefined;

interface PermissionedToolConfig<OutputArgs extends ZodRawShapeCompat | AnySchema, InputArgs extends ToolInputSchema> {
  title?: string;
  description?: string;
  inputSchema?: InputArgs;
  outputSchema?: OutputArgs;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

/**
 * Register an MCP tool only when the auth context holds the required Permission.
 * When the permission is missing, the tool is simply not registered and remains
 * invisible to the client. See Tech Design §5.2.
 *
 * Swarm worker contexts (`chw_`) are deny-by-default: a gated tool outside the worker
 * allow-list is never registered for them, whatever permission bits they carry.
 */
export function registerPermissionedTool<
  OutputArgs extends ZodRawShapeCompat | AnySchema,
  InputArgs extends ToolInputSchema = undefined,
>(
  server: McpServer,
  auth: AgentAuthContext,
  required: Permission,
  name: string,
  config: PermissionedToolConfig<OutputArgs, InputArgs>,
  handler: ToolCallback<InputArgs>,
): void {
  if (auth.swarmWorker && !isSwarmWorkerToolAllowed(name)) return;
  if (!auth.permissions.includes(required)) return;
  server.registerTool(name, config, handler);
}
