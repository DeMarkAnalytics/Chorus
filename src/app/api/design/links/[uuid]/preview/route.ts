import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { readPreview } from "@/services/design-plugins/embed.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const response = success(await readPreview(auth, (await params).uuid));
  response.headers.set("Cache-Control", "no-store");
  return response;
});
