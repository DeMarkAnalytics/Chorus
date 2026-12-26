// GET/PUT/DELETE /api/git-hosts/[hostId]/connection - the company's connection to a Git host; workspace admin only.
// The token is write-only: no response carries it.
import { NextRequest } from "next/server";
import { parseBody, withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { deleteGitHostConnection, getGitHostConnection, setGitHostConnection } from "@/services/git-hosts/connection.service";

type Params = { hostId: string };

function noStore<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export const GET = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return noStore(success(await getGitHostConnection(auth, (await params).hostId)));
});

export const PUT = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const body = await parseBody<unknown>(request);
  return noStore(success(await setGitHostConnection(auth, (await params).hostId, body, request.signal)));
});

export const DELETE = withErrorHandler<Params>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  return noStore(success(await deleteGitHostConnection(auth, (await params).hostId)));
});
