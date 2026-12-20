// GET /api/design/snapshots/[uuid]/image - the stored image bytes, after a project read check.
import { NextRequest, NextResponse } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { getSnapshotImage } from "@/services/design-plugins/snapshot.service";

export const GET = withErrorHandler<{ uuid: string }>(async (request: NextRequest, { params }) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  const { mime, bytes } = await getSnapshotImage(auth, (await params).uuid);
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=300",
      // The bytes come from a design tool: keep a directly opened SVG from running script on our origin.
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Content-Disposition": "inline",
    },
  });
});
