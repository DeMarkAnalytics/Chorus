// POST /api/design/links/create - create a new file in the design tool and link it to a proposal or document.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { createAndLink } from "@/services/design-plugins/link.service";
import { designResponse } from "../../respond";

export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const body = await parseBody<{ proposalUuid?: string; documentUuid?: string; providerId?: unknown; title?: unknown }>(request);
  if (!body || typeof body !== "object") return errors.validationError({ body: "must be an object" });
  return designResponse(await createAndLink(auth, body), 201);
});
