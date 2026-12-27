const verdicts = {
  "PASS": "pass",
  "PASS WITH NOTES": "pass_with_notes",
  "FAIL": "fail",
} as const;

export type Verdict = (typeof verdicts)[keyof typeof verdicts];

export function parseVerdict(content: string): Verdict | null {
  let verdict: Verdict | null = null;
  for (const [, label] of content.matchAll(/^VERDICT: (PASS WITH NOTES|PASS|FAIL)\b/gm)) {
    verdict = verdicts[label as keyof typeof verdicts];
  }
  return verdict;
}
