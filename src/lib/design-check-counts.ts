/**
 * The results of the design check that need a confirmation before an approval. The design was removed, is gone in
 * the design tool, was added, looks different, or has no picture from the submission to compare with. The server,
 * the approve window and the activity text all read this one list.
 */
export const DESIGN_RESULTS_TO_CONFIRM = ["removed", "missing", "added", "changed", "no_submitted_picture"] as const;

/**
 * What the activity of an approval says about its designs, from the counts per result that the approval stored
 * (`value.designCheck`). Null when it stored none, or none above zero: the designs looked the same as at submission.
 */
export function approvedDesignCounts(value: unknown): { changed: number; unchecked: number } | null {
  const stored = (value as { designCheck?: unknown } | null)?.designCheck;
  if (!stored || typeof stored !== "object") return null;
  const counts = stored as Record<string, unknown>;
  const count = (result: string) => {
    const n = counts[result];
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  const changed = DESIGN_RESULTS_TO_CONFIRM.reduce((sum, result) => sum + count(result), 0);
  const unchecked = count("unchecked");
  return changed + unchecked > 0 ? { changed, unchecked } : null;
}
