import { analyzeCron, formatRuns, groupRuns, type CronSpecial, type ParsedCron, type ParsedCronField } from "./cron-model";

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const WEEKDAY_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FIXED_TIME_LIMIT = 6;

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function listRuns(values: number[], label: (v: number) => string): string {
  return joinAnd(formatRuns(values, label, (a, b) => `${a} through ${b}`));
}

function hourLabel(hour: number): string {
  return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;
}

function minuteLabel(minute: number): string {
  return `:${String(minute).padStart(2, "0")}`;
}

function clock(hour: number, minute: number): string {
  return hourLabel(hour).replace(" ", `${minuteLabel(minute)} `);
}

function coversAll(field: ParsedCronField, size: number): boolean {
  return field.star || (!field.specials.length && field.values.length === size);
}

/** Reads a full-range list as `*`, and an uneven step (e.g. 45 minutes) as its values. */
function plainField(field: ParsedCronField, size: number): ParsedCronField {
  if (coversAll(field, size)) return { ...field, star: true, step: undefined };
  if (field.step !== undefined && size % field.step !== 0) return { ...field, step: undefined };
  return field;
}

type TimePart = { fixed: string[] } | { text: string };

function describeTime(minute: ParsedCronField, hour: ParsedCronField): TimePart {
  const fixedMinutes = !minute.star && minute.step === undefined;
  if (fixedMinutes && !hour.star && hour.step === undefined && minute.values.length * hour.values.length <= FIXED_TIME_LIMIT) {
    return { fixed: hour.values.flatMap((h) => minute.values.map((m) => clock(h, m))) };
  }
  if (fixedMinutes && hour.step !== undefined && minute.values.length === 1) {
    const m = minute.values[0];
    return { text: `Every ${hour.step} hours` + (m ? ` at ${minuteLabel(m)}` : "") };
  }

  let text: string;
  if (minute.star) text = "Every minute";
  else if (minute.step !== undefined) text = `Every ${minute.step} minutes`;
  else if (minute.values.length === 1 && minute.values[0] === 0) text = "Every hour";
  else text = `Every hour at ${joinAnd(minute.values.map(minuteLabel))}`;

  if (hour.star) return { text };
  if (hour.step !== undefined) return { text: `${text} during every ${ordinal(hour.step)} hour` };
  const hours = hour.values;
  if (hours.length === 1) return { text: `${text} during the ${hourLabel(hours[0])} hour` };
  if (groupRuns(hours).length === 1) {
    const first = clock(hours[0], minute.values[0]);
    const last = clock(hours[hours.length - 1], minute.values[minute.values.length - 1]);
    return { text: `${text} from ${first} to ${last}` };
  }
  return { text: `${text} during the ${joinAnd(hours.map(hourLabel))} hours` };
}

function specialLabel(special: CronSpecial): string {
  switch (special.kind) {
    case "lastDay":
      return "the last day";
    case "lastWeekday":
      return "the last weekday";
    case "nearestWeekday":
      return `the weekday nearest the ${ordinal(special.day)}`;
    case "nthWeekday": {
      const which = special.nth === "last" ? "last" : ordinal(special.nth);
      return `the ${which} ${WEEKDAY_LABELS[special.weekday]} of the month`;
    }
  }
}

/** Weekday phrase without a preposition; `every` is true for plain days ("Every Monday"). */
function weekdayPhrase(dow: ParsedCronField): { phrase: string; every: boolean } {
  const specials = dow.specials.map(specialLabel);
  if (!specials.length && dow.values.join() === "1,2,3,4,5") return { phrase: "weekday", every: true };
  // Monday-first (Sunday as 7), so 1-5 reads "Monday through Friday".
  const mondayFirst = dow.values.map((d) => d || 7).sort((a, b) => a - b);
  const days = mondayFirst.length ? listRuns(mondayFirst, (d) => WEEKDAY_LABELS[d % 7]) : "";
  return { phrase: joinAnd([days, ...specials].filter(Boolean)), every: !specials.length };
}

function monthDayPhrase(dom: ParsedCronField): string {
  if (dom.step !== undefined) return `every ${ordinal(dom.step)} day`;
  const runs = dom.values.length ? `the ${listRuns(dom.values, ordinal)}` : "";
  return joinAnd([runs, ...dom.specials.map(specialLabel)].filter(Boolean));
}

function monthPhrase(month: ParsedCronField): string {
  if (month.step !== undefined) return `every ${ordinal(month.step)} month`;
  return listRuns(month.values, (m) => MONTH_LABELS[m - 1]);
}

/** `lead` opens a fixed-time sentence; `suffix` follows a recurring one. */
function describeDays({ fields, dayAnd }: ParsedCron): { lead: string; suffix: string } {
  const { dayOfMonth, dayOfWeek } = fields;
  const month = plainField(fields.month, 12);
  const months = month.star ? "" : monthPhrase(month);
  const inMonths = months ? ` in ${months}` : "";

  // croner ORs the day fields unless one is a literal `*` or `+` is set.
  const orDays = !dayOfMonth.star && !dayOfWeek.star && !dayAnd;
  const domAll = coversAll(dayOfMonth, 31);
  const dowAll = coversAll(dayOfWeek, 7);
  if ((orDays && (domAll || dowAll)) || (domAll && dowAll)) {
    return { lead: `Every day${inMonths}`, suffix: inMonths.trim() };
  }
  const dom = domAll ? { ...dayOfMonth, star: true } : dayOfMonth;
  const dow = dowAll ? { ...dayOfWeek, star: true } : dayOfWeek;
  const days = monthDayPhrase(dom);
  if (dow.star) return { lead: `On ${days} of ${months || "every month"}`, suffix: `on ${days} of the month${inMonths}` };
  const weekday = weekdayPhrase(dow);
  const weekdayLead = weekday.every ? `every ${weekday.phrase}` : weekday.phrase;
  const weekdaySuffix = weekday.phrase === "weekday" ? "weekdays" : weekday.phrase;
  if (dom.star) {
    const lead = weekday.every ? `Every ${weekday.phrase}` : `On ${weekdayLead}`;
    return { lead: lead + inMonths, suffix: `on ${weekdaySuffix}${inMonths}` };
  }
  if (dayAnd) {
    const both = `on ${days} of the month when it is ${weekdaySuffix}${inMonths}`;
    return { lead: `O${both.slice(1)}`, suffix: both };
  }
  return {
    lead: `On ${days} of the month and ${weekdayLead}${inMonths}`,
    suffix: `on ${days} of the month and on ${weekdaySuffix}${inMonths}`,
  };
}

/** Plain-language summary of a 5-field cron, or null when the expression is invalid. */
export function describeCron(expression: string): string | null {
  const analysis = analyzeCron(expression);
  if (!analysis.ok) return null;
  if (!analysis.parsed) return `Custom schedule (${expression.trim()})`;
  const { minute, hour } = analysis.parsed.fields;
  const time = describeTime(plainField(minute, 60), plainField(hour, 24));
  const days = describeDays(analysis.parsed);
  if ("fixed" in time) return `${days.lead} at ${joinAnd(time.fixed)}`;
  return days.suffix ? `${time.text}, ${days.suffix}` : time.text;
}
