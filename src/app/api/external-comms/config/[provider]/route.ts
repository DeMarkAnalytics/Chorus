// GET/PUT /api/external-comms/config/[provider] - provider-declared settings; workspace admin only.
// Secrets are write-only: responses carry isSet and source, never the value.
import { NextRequest } from "next/server";
import { ApiError, withErrorHandler } from "@/lib/api-handler";
import { success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { configProblem, problemDetails } from "@/services/external-comms/config/problems";
import { getProviderConfigView, updateProviderConfig } from "@/services/external-comms/config/service";
import "@/services/external-comms/config/slack-runtime";
import { signedOut } from "../signed-out";

type Params = { provider: string };

function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return signedOut();
  return noStore(success(await getProviderConfigView(auth, (await params).provider)));
});

export const PUT = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return signedOut();
  const body: unknown = await request.json().catch(() => {
    const problem = configProblem("invalidJson");
    throw new ApiError("BAD_REQUEST", problem.message, 400, problemDetails(problem));
  });
  return noStore(success(await updateProviderConfig(auth, (await params).provider, body)));
});
