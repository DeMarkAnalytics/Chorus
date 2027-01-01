// src/mcp/tools/session.ts
// Agent Session MCP tools (available to all roles)
// UUID-Based Architecture: All operations use UUIDs

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  collectionPageSchema,
  collectionPageSizeSchema,
  collectionToolConfig,
  compactCollectionRow,
  enforceToolClassification,
  serializeBoundedCollection,
} from "./collection-contract";
import type { AgentAuthContext } from "@/types/auth";
import * as sessionService from "@/services/session.service";
import {
  AGENT_ACTIVITIES,
  REPORTED_ACTIVITY_REASON_MAX,
  REPORTED_ACTIVITY_TTL_MS,
  WAITING_ON,
} from "@/lib/agent-activity";

const REPORT_TTL_MINUTES = REPORTED_ACTIVITY_TTL_MS / 60_000;

export function registerSessionTools(server: McpServer, auth: AgentAuthContext) {
  server = enforceToolClassification(server);
  // chorus_list_sessions - List current agent's sessions
  server.registerTool(
    "chorus_list_sessions",
    collectionToolConfig({
      description: "List compact Session summaries for the current Agent. Use chorus_get_session for details.",
      inputSchema: z.object({
        status: z.enum(["active", "closed"]).optional().describe("Filter by status"),
        page: collectionPageSchema,
        pageSize: collectionPageSizeSchema,
      }),
    }),
    async ({ status, page, pageSize }) => {
      const sessions = await sessionService.listAgentSessions(
        auth.companyUuid,
        auth.actorUuid,
        status
      );
      const start = (page - 1) * pageSize;
      const rows = sessions
        .slice(start, start + pageSize)
        .map((session) =>
          compactCollectionRow(session, [
            "uuid",
            "name",
            "status",
            "agentUuid",
            "createdAt",
            "lastActiveAt",
            "closedAt",
          ]),
        );

      return {
        content: [{
          type: "text",
          text: serializeBoundedCollection({
            collectionKey: "sessions",
            rows,
            total: sessions.length,
            page,
            pageSize,
          }),
        }],
      };
    }
  );

  // chorus_get_session - Get session details
  server.registerTool(
    "chorus_get_session",
    {
      description: "Get Session details and active checkins. Reading does not count as activity.",
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
      }),
    },
    async ({ sessionUuid }) => {
      const session = await sessionService.getSession(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to access this Session" }], isError: true };
      }

      return {
        content: [{ type: "text", text: JSON.stringify(session, null, 2) }],
      };
    }
  );

  // chorus_create_session - Create a new session
  server.registerTool(
    "chorus_create_session",
    {
      description: "Create a new Agent Session. TIP: Before creating, call chorus_list_sessions first to check for existing sessions that can be reopened with chorus_reopen_session.",
      inputSchema: z.object({
        name: z.string().describe("Session name (e.g. 'frontend-worker')"),
        description: z.string().optional().describe("Session description"),
      }),
    },
    async ({ name, description }) => {
      const session = await sessionService.createSession({
        companyUuid: auth.companyUuid,
        agentUuid: auth.actorUuid,
        name,
        description,
      });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: session.uuid, name: session.name, status: session.status }, null, 2) }],
      };
    }
  );

  // chorus_close_session - Close a session
  server.registerTool(
    "chorus_close_session",
    {
      description: "Close a Session (batch checkout all checkins)",
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
      }),
    },
    async ({ sessionUuid }) => {
      const session = await sessionService.getSessionOwnership(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to close this Session" }], isError: true };
      }

      const closed = await sessionService.closeSession(auth.companyUuid, sessionUuid, { uuid: auth.actorUuid });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: closed.uuid, status: closed.status }, null, 2) }],
      };
    }
  );

  // chorus_reopen_session - Reopen a closed session
  server.registerTool(
    "chorus_reopen_session",
    {
      description: "Reopen a closed Session (closed → active). Use this to reuse a previous session instead of creating a new one.",
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
      }),
    },
    async ({ sessionUuid }) => {
      const session = await sessionService.getSessionOwnership(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to reopen this Session" }], isError: true };
      }

      if (session.status !== "closed") {
        return { content: [{ type: "text", text: `Session is ${session.status}, only closed sessions can be reopened` }], isError: true };
      }

      const reopened = await sessionService.reopenSession(auth.companyUuid, sessionUuid, { uuid: auth.actorUuid });

      return {
        content: [{ type: "text", text: JSON.stringify({ uuid: reopened.uuid, status: reopened.status }, null, 2) }],
      };
    }
  );

  // chorus_session_checkin_task - Check in session to a task
  server.registerTool(
    "chorus_session_checkin_task",
    {
      description: "Check in a Session to a specified Task",
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ sessionUuid, taskUuid }) => {
      const session = await sessionService.getSession(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to operate this Session" }], isError: true };
      }

      const checkin = await sessionService.sessionCheckinToTask(
        auth.companyUuid,
        sessionUuid,
        taskUuid
      );

      return {
        content: [{ type: "text", text: JSON.stringify({ sessionUuid, taskUuid, checkedInAt: checkin.checkinAt }, null, 2) }],
      };
    }
  );

  // chorus_session_checkout_task - Check out session from a task
  server.registerTool(
    "chorus_session_checkout_task",
    {
      description: "Check out a Session from a specified Task",
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
        taskUuid: z.string().describe("Task UUID"),
      }),
    },
    async ({ sessionUuid, taskUuid }) => {
      const session = await sessionService.getSession(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to operate this Session" }], isError: true };
      }

      await sessionService.sessionCheckoutFromTask(auth.companyUuid, sessionUuid, taskUuid);

      return {
        content: [{ type: "text", text: `Successfully checked out from task ${taskUuid}` }],
      };
    }
  );

  // chorus_session_heartbeat - Session heartbeat
  server.registerTool(
    "chorus_session_heartbeat",
    {
      description: `Session heartbeat: records activity (updates lastActiveAt). Checkin, checkout and work reports with a sessionUuid do this too; reading a Session does not. Optionally report what the agent is doing; the report overrides the lifecycle-derived pixel-workspace activity for ${REPORT_TTL_MINUTES} minutes. A token limit that keeps the agent in the arcade goes before the report. clearActivity drops the report early.`,
      inputSchema: z.object({
        sessionUuid: z.string().describe("Session UUID"),
        activity: z
          .enum(AGENT_ACTIVITIES)
          .optional()
          .describe("Optional self-reported activity: working | waiting | researching | planning | idle"),
        waitingOn: z
          .enum(WAITING_ON)
          .optional()
          .describe("When activity is waiting: blocked on a human (comment, review, approval) or a machine (CI, build, rate limit, Copilot, background job)"),
        activityReason: z
          .string()
          .max(REPORTED_ACTIVITY_REASON_MAX)
          .optional()
          .describe("Optional short detail shown with the activity, e.g. \"waiting for CI\""),
        clearActivity: z
          .boolean()
          .optional()
          .describe("Drop the previous report so the lifecycle-derived activity shows again"),
      }),
    },
    async ({ sessionUuid, activity, waitingOn, activityReason, clearActivity }) => {
      const session = await sessionService.getSession(auth.companyUuid, sessionUuid);
      if (!session) {
        return { content: [{ type: "text", text: "Session not found" }], isError: true };
      }

      if (session.agentUuid !== auth.actorUuid) {
        return { content: [{ type: "text", text: "No permission to operate this Session" }], isError: true };
      }

      if ((waitingOn || activityReason) && !activity) {
        return {
          content: [{ type: "text", text: "waitingOn and activityReason require activity" }],
          isError: true,
        };
      }
      if (clearActivity && activity) {
        return {
          content: [{ type: "text", text: "Pass either activity or clearActivity, not both" }],
          isError: true,
        };
      }

      await sessionService.heartbeatSession(
        auth.companyUuid,
        sessionUuid,
        clearActivity
          ? null
          : activity
            ? { activity, waitingOn: waitingOn ?? null, reason: activityReason ?? null }
            : undefined,
      );

      return {
        content: [{ type: "text", text: `Heartbeat successful: ${new Date().toISOString()}` }],
      };
    }
  );
}
