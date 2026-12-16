import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, parseBody } from "@/lib/api-handler";

export const cadenceInput = z.object({
  cron: z.string(),
  timezone: z.string(),
});

const scheduleInput = cadenceInput.extend({
  name: z.string(),
  assigneeUuid: z.string(),
  enabled: z.boolean().optional(),
  isDeploy: z.boolean().optional(),
  template: z.object({
    title: z.string(),
    description: z.string().nullable().optional(),
    priority: z.enum(["low", "medium", "high"]).optional(),
    storyPoints: z.number().nullable().optional(),
    acceptanceCriteriaItems: z.array(z.object({
      description: z.string(),
      required: z.boolean().optional(),
    })),
  }),
});

export const createScheduleInput = scheduleInput.extend({ projectUuid: z.string() }).strict();
export const updateScheduleInput = scheduleInput.partial().strict();

export async function parseScheduleInput<T>(request: NextRequest, input: z.ZodType<T>): Promise<T> {
  const parsed = input.safeParse(await parseBody(request));
  if (!parsed.success) throw new ApiError("BAD_REQUEST", "Invalid schedule payload", 400, parsed.error.issues);
  return parsed.data;
}
