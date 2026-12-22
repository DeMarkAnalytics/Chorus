// GET /api/external-comms/config/[provider]/users - active workspace users a map field can point to; workspace admin only.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { error, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { configProblem, problemDetails } from "@/services/external-comms/config/problems";
import { listMappableUsers } from "@/services/external-comms/config/service";

const signedOut = configProblem("unauthenticated");

export const GET = withErrorHandler<{ provider: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return error("UNAUTHORIZED", signedOut.message, problemDetails(signedOut));
  const response = success(await listMappableUsers(auth, (await params).provider));
  response.headers.set("Cache-Control", "no-store");
  return response;
});
