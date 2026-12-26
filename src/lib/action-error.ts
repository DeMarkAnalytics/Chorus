import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";

type ErrorClass = abstract new (...args: never[]) => Error;

/**
 * The text a server action answers for an error it caught. A refusal (an ApiError, or one of the classes in
 * `refusals`) keeps its own text. Anything else is logged with `context` and answered with `fallback`.
 */
export function actionErrorText(
  error: unknown,
  fallback: string,
  { context = {}, refusals = [] }: { context?: Record<string, unknown>; refusals?: ErrorClass[] } = {},
): string {
  if ([ApiError, ...refusals].some((refusal) => error instanceof refusal)) return (error as Error).message;
  logger.error({ err: error, ...context }, fallback);
  return fallback;
}
