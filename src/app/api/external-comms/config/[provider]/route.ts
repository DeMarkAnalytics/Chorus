// GET/PUT /api/external-comms/config/[provider] - provider-declared settings; workspace admin only.
// Secrets are write-only: responses carry isSet and source, never the value.
import { NextRequest } from "next/server";
import { ApiError, withErrorHandler } from "@/lib/api-handler";
import { error, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { configProblem, problemDetails } from "@/services/external-comms/config/problems";
import { getProviderConfigView, updateProviderConfig } from "@/services/external-comms/config/service";
import "@/services/external-comms/config/slack-runtime";

type Params = { provider: string };
const signedOut = configProblem("unauthenticated");

function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return error("UNAUTHORIZED", signedOut.message, problemDetails(signedOut));
  return noStore(success(await getProviderConfigView(auth, (await params).provider)));
});

export const PUT = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return error("UNAUTHORIZED", signedOut.message, problemDetails(signedOut));
  const body: unknown = await request.json().catch(() => {
    const problem = configProblem("invalidJson");
    throw new ApiError("BAD_REQUEST", problem.message, 400, problemDetails(problem));
  });
  return noStore(success(await updateProviderConfig(auth, (await params).provider, body)));
});
