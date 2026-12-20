// /api/design/links - list the design links of a proposal, document or project, and link a pasted URL.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { linkDesign, listLinks } from "@/services/design-plugins/link.service";
import { designResponse } from "../respond";

export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const query = new URL(request.url).searchParams;
  const links = await listLinks(auth, {
    proposalUuid: query.get("proposalUuid") ?? undefined,
    documentUuid: query.get("documentUuid") ?? undefined,
    projectUuid: query.get("projectUuid") ?? undefined,
  });
  return success({ links });
});

export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const body = await parseBody<{ proposalUuid?: string; documentUuid?: string; providerId?: unknown; url?: unknown }>(request);
  if (!body || typeof body !== "object") return errors.validationError({ body: "must be an object" });
  return designResponse(await linkDesign(auth, { ...body, urlOrId: body.url }), 201);
});
