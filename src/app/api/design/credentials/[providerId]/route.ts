// /api/design/credentials/[providerId] - the caller's own design token. Agents call this with their Chorus API key
// (there is deliberately no MCP tool). The token is write-only: responses carry status, never the secret.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import {
  getOwnCredentialStatus,
  listProviderCredentials,
  revokeCredential,
  setOwnCredential,
  type SetCredentialInput,
} from "@/services/design-plugins/credential.service";
import type { CredentialActorType } from "@/services/design-plugins/credential-cleanup";

type Params = { providerId: string };

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { providerId } = await params;
  if (new URL(request.url).searchParams.get("actors") === "all") {
    return success({ credentials: await listProviderCredentials(auth, providerId) });
  }
  return success(await getOwnCredentialStatus(auth, providerId));
});

export const PUT = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const body = await parseBody<SetCredentialInput>(request);
  if (!body || typeof body !== "object") return errors.validationError({ body: "must be an object" });
  return success(await setOwnCredential(auth, (await params).providerId, body));
});

// Own token by default; `?actorType=&actorUuid=` revokes another actor's token (workspace admin, or the agent's owner).
export const DELETE = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const query = new URL(request.url).searchParams;
  const actorType = query.get("actorType");
  const actorUuid = query.get("actorUuid");
  let target;
  if (actorType !== null || actorUuid !== null) {
    if ((actorType !== "user" && actorType !== "agent") || !actorUuid) {
      return errors.validationError({ actor: "actorType (user|agent) and actorUuid are both required" });
    }
    target = { actorType: actorType as CredentialActorType, actorUuid };
  }
  return success(await revokeCredential(auth, (await params).providerId, target));
});
