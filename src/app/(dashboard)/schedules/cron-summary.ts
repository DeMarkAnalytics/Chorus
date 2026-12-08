import cronstrue from "cronstrue";
import "cronstrue/locales/ja";
import "cronstrue/locales/ko";
import "cronstrue/locales/zh_CN";
import { describeCron } from "@/lib/cron-describe";

const CRON_LOCALES: Record<string, string> = { zh: "zh_CN", ja: "ja", ko: "ko" };

/**
 * cronstrue's reading of a cron, or null when it could misdescribe it.
 * Croner ORs the day selectors by default. The formatter can describe those
 * expressions as AND, and can normalize selectors such as *\/1 differently.
 * Standalone last/nearest/nth selectors agree across parsers. Combinations
 * such as 5-6L and MON-FRI#2 must keep their raw expressions.
 */
export function cronstrueSummary(cron: string, locale: string): string | null {
  const [, , dayOfMonth = "", , dayOfWeek = ""] = cron.trim().split(/\s+/);
  const andDays = dayOfWeek.startsWith("+");
  const ambiguousMonthDay = /[LW]/i.test(dayOfMonth) && !/^(?:LW?|[0-9]{1,2}W)$/i.test(dayOfMonth);
  const ambiguousWeekDay = /[L#]/i.test(dayOfWeek) &&
    !/^\+?(?:0*[0-7]|SUN|MON|TUE|WED|THU|FRI|SAT)(?:L|#[1-5])$/i.test(dayOfWeek);
  const unambiguousDays = andDays || [dayOfMonth, dayOfWeek].some((field) => field === "*" || field === "?");
  if (!unambiguousDays || ambiguousMonthDay || ambiguousWeekDay) return null;
  try {
    return cronstrue.toString(cron.replace(/\+/g, ""), {
      locale: CRON_LOCALES[locale] ?? "en",
      logicalAndDayFields: andDays,
    });
  } catch {
    return null;
  }
}

/**
 * The schedule form's plain-language summary: Chorus's own describer for English,
 * cronstrue for other locales. Null when no reliable reading exists.
 */
export function cronSummary(cron: string, locale: string): string | null {
  return locale === "en" ? describeCron(cron) : cronstrueSummary(cron, locale);
}
