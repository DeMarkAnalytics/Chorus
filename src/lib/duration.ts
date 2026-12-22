const UNITS = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1_000]] as const;

// Milliseconds as the largest whole unit, e.g. 1209600000 -> "14d", 90000 -> "90s".
export function formatDuration(ms: number): string {
  for (const [unit, size] of UNITS) {
    if (ms !== 0 && ms % size === 0) return `${ms / size}${unit}`;
  }
  return ms === 0 ? "0s" : `${ms}ms`;
}

// "14d", "1h 30m", "500ms" -> milliseconds; undefined when the text is not a duration.
export function parseDuration(text: string): number | undefined {
  const compact = text.trim().toLowerCase().replace(/\s+/g, "");
  if (!/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/.test(compact)) return undefined;
  let total = 0;
  for (const [, amount, unit] of compact.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/g)) {
    total += Number(amount) * (unit === "ms" ? 1 : UNITS.find(([name]) => name === unit)![1]);
  }
  return Math.round(total);
}
