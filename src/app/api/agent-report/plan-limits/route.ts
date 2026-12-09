// src/app/api/agent-report/plan-limits/route.ts
// POST — an agent reports one plan-limit snapshot (tech design C3). Identity comes only from its API key.

import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext, isAgent } from "@/lib/auth";
import { IDENTITY_FIELDS, recordPlanLimitSnapshots } from "@/services/plan-limit.service";

export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (!isAgent(auth)) return errors.forbidden("Plan-limit reports require an agent API key");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errors.badRequest("Invalid JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errors.badRequest("Body must be a single plan-limit snapshot");
  }
  const identity = IDENTITY_FIELDS.filter((f) => Object.hasOwn(body, f));
  if (identity.length > 0) {
    return errors.badRequest(`Identity fields are not accepted: ${identity.join(", ")}`);
  }

  const result = await recordPlanLimitSnapshots({
    companyUuid: auth.companyUuid,
    agentUuid: auth.actorUuid,
    snapshots: [body],
  });
  if (!result.ok) return errors.badRequest(result.message);
  return NextResponse.json({ success: true, data: { written: result.written } }, { status: 202 });
});
