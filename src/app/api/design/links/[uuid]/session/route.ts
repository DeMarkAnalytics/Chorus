// POST /api/design/links/[uuid]/session - editor URL, optional embed URL and the agent connection hint.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { openSession } from "@/services/design-plugins/session.service";
import { designResponse } from "../../../respond";

export const POST = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const automatic = request.headers.get("X-Design-Session") !== "share";
  const response = designResponse(await openSession(auth, (await params).uuid, { automatic }));
  response.headers.set("Cache-Control", "no-store");
  return response;
});
