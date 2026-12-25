// GET/PUT /api/design/config/[providerId] - Company-wide provider settings for workspace admins.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { getConfigForAdmin, updateProviderConfig } from "@/services/design-plugins/config.service";

type Params = { providerId: string };

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return success(await getConfigForAdmin(auth, (await params).providerId));
});

export const PUT = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const body = await parseBody<{ enabled?: unknown; config?: unknown }>(request);
  if (!body || typeof body !== "object") return errors.validationError({ body: "must be an object" });
  return success(await updateProviderConfig(auth, (await params).providerId, body));
});
