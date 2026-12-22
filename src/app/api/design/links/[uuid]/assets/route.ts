import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { listAssets } from "@/services/design-plugins/assets.service";
import { designResponse } from "../../../respond";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return designResponse(await listAssets(auth, (await params).uuid));
});
