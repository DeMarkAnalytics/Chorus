// src/mcp/tools/schema-utils.ts
// Defensive coercion for MCP tool array parameters.
// Some MCP clients (e.g. Claude Code) intermittently serialize array arguments
// as JSON strings instead of native arrays. This helper transparently handles both.
// See: https://github.com/Chorus-AIDLC/Chorus/issues/8

import { z } from "zod";

/** Lets a list schema also accept the JSON string of a list. Its limits and description stay as they are. */
export function acceptJsonList<T extends z.ZodTypeAny>(list: T) {
  return z.preprocess((val) => {
    if (typeof val === "string") {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // not valid JSON — fall through and let Zod report the real error
      }
    }
    return val;
  }, list);
}

/**
 * Drop-in replacement for `z.array(schema)` that also accepts a JSON-encoded
 * string and parses it back into an array before Zod validation runs.
 *
 * Usage:  zArray(z.string())          // replaces z.array(z.string())
 *         zArray(z.object({...}))     // replaces z.array(z.object({...}))
 *         zArray(z.string(), 200)     // replaces z.array(z.string()).max(200)
 */
export function zArray<T extends z.ZodTypeAny>(schema: T, max?: number) {
  return acceptJsonList(max === undefined ? z.array(schema) : z.array(schema).max(max));
}

/** One structured question, shared by the elaboration and generic question-round tools. */
export const questionItemSchema = z.object({
  id: z.string().describe("Unique question identifier"),
  text: z.string().describe("Question text"),
  category: z.enum(["functional", "non_functional", "business_context", "technical_context", "user_scenario", "scope"]).describe("Question category"),
  options: zArray(z.object({
    id: z.string().describe("Option identifier"),
    label: z.string().describe("Option label"),
    description: z.string().optional().describe("Option description"),
  })).describe("Answer options (2-5). Do NOT include an 'Other' option — the UI adds a free-text 'Other' to every question automatically."),
  required: z.boolean().optional().describe("Whether the question is required (default: true)"),
});

/** One answer, shared by the elaboration and generic question-round tools. */
export const answerItemSchema = z.object({
  questionId: z.string().describe("Question ID to answer"),
  selectedOptionId: z.string().nullable().describe("Selected option ID. Set to null for free-text 'Other' answers."),
  customText: z.string().nullable().describe("Optional note when an option is selected, or REQUIRED free-text when selectedOptionId is null ('Other'). At least one of selectedOptionId or customText must be non-null."),
});
