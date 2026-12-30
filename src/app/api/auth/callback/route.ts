// src/app/api/auth/callback/route.ts
// OIDC Callback API - Registers user in database
// UUID-Based Architecture: All operations use UUIDs
// Stores OIDC access token in HTTP-only cookie for Server Actions

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ApiError } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { findOrCreateUserByOidc, getCompanyByUuid } from "@/services/user.service";
import { getCookieOptions, getMaxAgeFromJwt, resolveRefreshCookieMaxAge, REFRESH_TOKEN_COOKIE_MAX_AGE } from "@/lib/cookie-utils";
import { tokenFingerprint } from "@/lib/token-fingerprint";
import logger from "@/lib/logger";
import { verifyOidcCallbackTokens } from "@/lib/oidc-auth";

const callbackLogger = logger.child({ module: "oidc-callback" });

const callbackSchema = z.object({
  companyUuid: z.string().uuid(),
  idToken: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().optional(),
  oidcSub: z.string().optional(),
  email: z.string().optional(),
  name: z.string().optional(),
});

export async function POST(request: NextRequest) {
  try {
    const parsed = callbackSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return errors.badRequest("Invalid OIDC callback");

    const { companyUuid, idToken, accessToken, refreshToken, oidcSub, email, name } = parsed.data;
    const company = await getCompanyByUuid(companyUuid);
    if (!company) return errors.notFound("Company not found");
    if (!company.oidcEnabled || company.localAuthEnabled || !company.oidcIssuer || !company.oidcClientId) {
      return errors.badRequest("OIDC is not configured for this company");
    }

    const identity = await verifyOidcCallbackTokens(idToken, accessToken, company.oidcIssuer, company.oidcClientId);
    if (!identity
      || (oidcSub !== undefined && oidcSub !== identity.sub)
      || (email !== undefined && email !== identity.email)
      || (name !== undefined && name !== identity.name)) {
      return errors.unauthorized("Invalid OIDC identity");
    }

    const user = await findOrCreateUserByOidc({
      oidcSub: identity.sub,
      email: identity.email,
      emailVerified: identity.emailVerified,
      name: identity.name,
      companyUuid: company.uuid,
    });

    // Create response with user info
    const response = NextResponse.json({
      success: true,
      data: {
        user: {
          uuid: user.uuid,
          email: user.email,
          name: user.name,
        },
        company: {
          uuid: company.uuid,
          name: company.name,
        },
      },
    });

    // Store access token in HTTP-only cookie for Server Actions
    response.cookies.set("oidc_access_token", accessToken, getCookieOptions(getMaxAgeFromJwt(accessToken)));

    // Store refresh token for server-side token refresh (middleware). This token comes
    // from the client body (oidc-client-ts), not a server-side IdP token response, so
    // refresh_expires_in is not observable here — use the centralized default lifetime.
    if (refreshToken) {
      response.cookies.set("oidc_refresh_token", refreshToken, getCookieOptions(resolveRefreshCookieMaxAge()));
    }

    // Store client_id and issuer for server-side token refresh (middleware). These
    // config cookies must live at least as long as the refresh token (the middleware
    // needs them to perform a refresh), so they share its centralized lifetime.
    if (company.oidcClientId) {
      response.cookies.set("oidc_client_id", company.oidcClientId, getCookieOptions(REFRESH_TOKEN_COOKIE_MAX_AGE));
    }
    if (company.oidcIssuer) {
      response.cookies.set("oidc_issuer", company.oidcIssuer, getCookieOptions(REFRESH_TOKEN_COOKIE_MAX_AGE));
    }

    // Diagnostics (idea 3bf0819c): record the refresh token's fingerprint at BIRTH so
    // its lineage is traceable through middleware oidc_refresh / sync_token log lines.
    // Fingerprints only — never token material.
    callbackLogger.info(
      {
        event: "login_tokens_issued",
        rtFp: await tokenFingerprint(refreshToken),
        userUuid: user.uuid,
      },
      "OIDC login tokens issued"
    );

    return response;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return errors.unauthorized(error.message);
    logger.error({ err: error }, "OIDC callback error");
    return errors.internal("Failed to process OIDC callback");
  }
}
