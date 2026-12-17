import type { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, parseBody } from "@/lib/api-handler";

// The run time is text the server resolves with resolveAtTime; clients never send an instant.
export const atTimeInput = z.object({
  when: z.string().optional(),
  local: z.string().optional(),
  timezone: z.string(),
}).strict();

const atJobInput = atTimeInput.extend({
  name: z.string(),
  assigneeUuid: z.string(),
  enabled: z.boolean().optional(),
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

export const createAtJobInput = atJobInput.extend({ projectUuid: z.string() }).strict();
export const updateAtJobInput = atJobInput.partial().strict();

export const AT_JOB_LIST_STATES = ["pending", "paused", "missed"] as const;

export async function parseAtJobInput<T>(request: NextRequest, input: z.ZodType<T>): Promise<T> {
  const parsed = input.safeParse(await parseBody(request));
  if (!parsed.success) throw new ApiError("BAD_REQUEST", "Invalid at job payload", 400, parsed.error.issues);
  return parsed.data;
}
