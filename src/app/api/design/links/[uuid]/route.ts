// DELETE /api/design/links/[uuid] - unlink a design (its snapshots go with it).
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { unlinkDesign } from "@/services/design-plugins/link.service";

export const DELETE = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return success(await unlinkDesign(auth, (await params).uuid));
});
