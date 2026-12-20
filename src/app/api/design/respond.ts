import { NextResponse } from "next/server";
import type { DesignProviderErrorCode, DesignResult } from "@/services/design-plugins/provider";

const STATUS: Record<DesignProviderErrorCode, number> = {
  unsupported: 422, auth: 403, not_found: 404, editor_not_open: 409, timeout: 504, upstream: 502,
};

// A provider failure is an expected outcome: error.code is DESIGN_<CODE> so clients can tell it from a Chorus error.
export function designResponse<T extends object>(result: DesignResult<T>, successStatus = 200): NextResponse {
  if (result.ok) {
    const data: Record<string, unknown> = { ...result };
    delete data.ok;
    return NextResponse.json({ success: true, data }, { status: successStatus });
  }
  return NextResponse.json(
    { success: false, error: { code: `DESIGN_${result.code.toUpperCase()}`, message: result.message } },
    { status: STATUS[result.code] },
  );
}

