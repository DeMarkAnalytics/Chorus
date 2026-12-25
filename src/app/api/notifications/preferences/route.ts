// src/app/api/notifications/preferences/route.ts
// Notifications API — Get and update notification preferences

import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandler, parseBody } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext, isUser } from "@/lib/auth";
import * as notificationService from "@/services/notification.service";
import { NOTIFICATION_PREFERENCE_KEYS, type NotificationPreferenceKey } from "@/services/notification.service";

// Every setting is optional, so a caller sends only what it changes. Fields that are not
// settings are dropped here, and a setting that is not true or false is refused.
const preferencesInput = z.object(
  Object.fromEntries(NOTIFICATION_PREFERENCE_KEYS.map((key) => [key, z.boolean().optional()])) as Record<
    NotificationPreferenceKey,
    z.ZodOptional<z.ZodBoolean>
  >
);

// GET /api/notifications/preferences — Get preferences
export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  const ownerType = isUser(auth) ? "user" : "agent";
  const ownerUuid = auth.actorUuid;

  const preferences = await notificationService.getPreferences(
    auth.companyUuid,
    ownerType,
    ownerUuid
  );

  return success(preferences);
});

// PUT /api/notifications/preferences — Update preferences
export const PUT = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  const ownerType = isUser(auth) ? "user" : "agent";
  const ownerUuid = auth.actorUuid;

  const input = preferencesInput.safeParse(await parseBody<unknown>(request));
  if (!input.success) {
    return errors.badRequest("Send an object in which each notification preference is true or false");
  }

  const preferences = await notificationService.updatePreferences(
    auth.companyUuid,
    ownerType,
    ownerUuid,
    input.data
  );

  return success(preferences);
});
