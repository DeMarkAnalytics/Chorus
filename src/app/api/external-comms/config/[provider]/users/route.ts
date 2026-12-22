// GET /api/external-comms/config/[provider]/users - active workspace users a map field can point to; workspace admin only.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { listMappableUsers } from "@/services/external-comms/config/service";
import { signedOut } from "../../signed-out";

export const GET = withErrorHandler<{ provider: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return signedOut();
  const response = success(await listMappableUsers(auth, (await params).provider));
  response.headers.set("Cache-Control", "no-store");
  return response;
});
