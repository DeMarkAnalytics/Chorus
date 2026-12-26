// src/app/api/daemon/resume/route.ts
// User-triggered resume of an interrupted wake (子3 — daemon-interrupt-resume;
// widened by add-crash-execution-resume).
//
// The Agent Connections UI and the daemon chat window call this when a user clicks
// "Resume" on an interrupted execution row. It (1) validates the row is
// `interrupted` with reason `user` OR `crash` (a crash is manually resumable too —
// that covers a subprocess crash while the daemon stays online, which
// reconnect-backfill never reaches; a daemon restart still auto-recovers a crash),
// (2) records the row's transition back to `running`, and (3) dispatches a `resume`
// control command — carrying the prior reason as `resumeReason` so the daemon can
// inject a crash-specific continue instruction — over the same per-connection
// control channel as interrupt, so the daemon re-spawns and continues the session
// via `claude --resume <directIdeaUuid>`. Steps 1 to 3 are `resumeInterruptedRun`.
//
// Entity-generic + connection-targeted (task / idea / proposal / document), so it
// lives on the daemon surface keyed by connection + entity — NOT a Task-level
// endpoint. Authorization is the shared `authorizeConnectionControl`; a connection
// absent within the caller's company → 404 non-disclosure. NOT an MCP tool, NO new permission bit.

import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { authorizeConnectionControl, CONTROL_ENTITY_TYPES } from "@/services/daemon-control.service";
import { resumeInterruptedRun } from "@/services/daemon-resume.service";

const bodySchema = z.object({
  connectionUuid: z.string().min(1),
  entityType: z.enum([...CONTROL_ENTITY_TYPES]),
  entityUuid: z.string().min(1),
  sessionId: z.string().optional(),
});

// POST /api/daemon/resume — resume an interrupted wake (user- or crash-interrupted).
export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return errors.badRequest("Invalid JSON body");
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return errors.validationError(parsed.error.flatten());
  }
  const { connectionUuid, entityType, entityUuid, sessionId } = parsed.data;

  const authz = await authorizeConnectionControl(auth, connectionUuid, "control");
  if (!authz.ok) {
    return authz.reason === "not_found"
      ? errors.notFound("Connection")
      : errors.forbidden("Not authorized to resume for this connection");
  }

  const result = await resumeInterruptedRun({
    companyUuid: auth.companyUuid, agentUuid: authz.target.agentUuid, connectionUuid, entityType, entityUuid, sessionId,
  });
  if (!result.ok) {
    if (result.reason === "offline") {
      return errors.badRequest("The daemon for this connection is offline; reconnect it before resuming.");
    }
    if (result.reason === "no_turn") {
      return errors.conflict("Could not prepare the resumed run; the execution is still interrupted — try again.");
    }
    if (result.reason === "not_found") return errors.notFound("Execution");
    return errors.badRequest(
      `Execution is not resumable (status=${result.status}, reason=${result.interruptedReason ?? "none"})`,
    );
  }

  return success({ resumed: true });
});
