// POST /api/design/links/[uuid]/snapshot - refresh: take a new, unpinned snapshot with the caller's credential.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { refreshLink } from "@/services/design-plugins/snapshot.service";
import { designResponse } from "../../../respond";

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return designResponse(await refreshLink(auth, (await params).uuid), 201);
});
