import { z } from "zod";

const notificationSchema = z.object({
  uuid: z.string().min(1),
  action: z.string().min(1),
  entityType: z.string().min(1),
  entityUuid: z.string().min(1),
  projectUuid: z.string(),
  recipientType: z.literal("agent"),
  recipientUuid: z.string().min(1),
  message: z.string(),
  entityTitle: z.string(),
  projectName: z.string(),
  actorType: z.string(),
  actorUuid: z.string(),
  actorName: z.string(),
  instructionText: z.string().nullable().optional(),
  // Set on the `mentioned` wake that carries an approval answer. Daemons that do not know it ignore it.
  approvalRequestUuid: z.string().nullable().optional(),
});

const wakeContextSchema = z.object({
  version: z.literal(1),
  notificationUuid: z.string().min(1),
  notification: notificationSchema,
}).refine((context) => context.notificationUuid === context.notification.uuid);

export type WakeContext = z.infer<typeof wakeContextSchema>;

export function parseWakeContext(value: unknown): WakeContext | null {
  const parsed = wakeContextSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function createWakeContext(notification: unknown): WakeContext | null {
  const parsed = notificationSchema.safeParse(notification);
  if (!parsed.success) return null;
  // Left out when empty, so every other wake keeps the context it had before the field existed.
  const { approvalRequestUuid, ...rest } = parsed.data;
  return {
    version: 1,
    notificationUuid: rest.uuid,
    notification: approvalRequestUuid ? { ...rest, approvalRequestUuid } : rest,
  };
}
