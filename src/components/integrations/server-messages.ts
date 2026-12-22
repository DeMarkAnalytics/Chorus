import type { ProblemRef } from "@/services/external-comms/config/problems";

interface Translate {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
}

// Translates a config API problem by its code; a code with no string is shown as the API's English message.
export function problemText(problem: ProblemRef | undefined, message: string, t: Translate): string {
  const key = `serverErrors.${problem?.code}`;
  return problem && t.has(key) ? t(key, problem.params) : message;
}
