// GET /api/design/snapshots/[uuid] - snapshot metadata with tokens and code; the image is a separate route.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { getSnapshot } from "@/services/design-plugins/snapshot.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return success({ snapshot: await getSnapshot(auth, (await params).uuid) });
});
