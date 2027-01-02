import { z } from "zod";
import type { IdeaBranchDelivery } from "@/services/task-delivery.service";

// Where the work of the wake's task or idea goes. See task-delivery.service.
const deliverySchema: z.ZodType<IdeaBranchDelivery> = z.object({
  mode: z.literal("idea_branch"),
  branch: z.string().min(1),
  taskBranch: z.string().min(1).nullable(),
  repositories: z.array(z.object({
    repository: z.string().min(1),
    target: z.enum(["idea_branch", "own_pr"]),
    pullRequestUrl: z.string().nullable(),
    status: z.string().nullable(),
  })),
  taskSet: z.object({ position: z.number().int(), title: z.string(), waiting: z.boolean() }).optional(),
});

// One message that found the agent offline. The wake that delivers it lists every message of its task or idea.
const missedMessageSchema = z.object({
  action: z.string().min(1),
  actorType: z.string(),
  actorUuid: z.string(),
  actorName: z.string(),
  /** Shortened. The agent reads the full text where the message is about. */
  message: z.string(),
  sentAt: z.string().min(1),
  entityType: z.string().min(1),
  entityUuid: z.string().min(1),
  entityTitle: z.string(),
  approvalRequestUuid: z.string().optional(),
});
export type MissedMessage = z.infer<typeof missedMessageSchema>;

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
  // Set only when the work goes to the idea's branch and the recipient has the task or the idea. Daemons that do not know it ignore it.
  // A value this server can't read is dropped: the wake still goes out, and the agent reads `delivery` from the task.
  delivery: deliverySchema.optional().catch(undefined),
  // Set only on a wake for messages that came while the agent or its folder was offline. Daemons that do not know it ignore it.
  missed: z.array(missedMessageSchema).optional().catch(undefined),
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

// A notification row has no `delivery` and no `missed`: `withDelivery` and `withMissed` add them when the wake is stored.
const notificationRowSchema = notificationSchema.omit({ delivery: true, missed: true });

export function createWakeContext(notification: unknown): WakeContext | null {
  const parsed = notificationRowSchema.safeParse(notification);
  if (!parsed.success) return null;
  // Left out when empty, so every other wake keeps the context it had before the field existed.
  const { approvalRequestUuid, ...rest } = parsed.data;
  return {
    version: 1,
    notificationUuid: rest.uuid,
    notification: approvalRequestUuid ? { ...rest, approvalRequestUuid } : rest,
  };
}

/** The same context with where the work goes. Without a delivery the context is returned as it is. */
export function withDelivery(context: WakeContext, delivery: IdeaBranchDelivery | null): WakeContext {
  return delivery ? { ...context, notification: { ...context.notification, delivery } } : context;
}

/** The same context with the messages that this wake delivers late. */
export function withMissed(context: WakeContext, missed: MissedMessage[]): WakeContext {
  return { ...context, notification: { ...context.notification, missed } };
}
