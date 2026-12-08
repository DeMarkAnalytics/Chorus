import { isValidCron } from "./cron";
import { ordinal, parseCronFields, WEEKDAY_LABELS, type ParsedCronField } from "./cron-model";

const MONTH_LABELS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const FIXED_TIME_LIMIT = 4;

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Collapses runs of 3+ consecutive values into "a through b". */
function listRuns(values: number[], label: (v: number) => string, through = (a: string, b: string) => `${a} through ${b}`) {
  const parts: string[] = [];
  for (let i = 0; i < values.length; ) {
    let j = i;
    while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
    if (j - i >= 2) parts.push(through(label(values[i]), label(values[j])));
    else for (let k = i; k <= j; k++) parts.push(label(values[k]));
    i = j + 1;
  }
  return joinAnd(parts);
}

function clock(hour: number, minute: number): string {
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
}

function hourLabel(hour: number): string {
  return `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? "AM" : "PM"}`;
}

function everyNth(step: number, unit: string, span: number): string {
  return span % step === 0 ? `Every ${step} ${unit}s` : `Every ${ordinal(step)} ${unit}`;
}

function isContiguous(values: number[]): boolean {
  return values.length > 1 && values.every((v, i) => i === 0 || v === values[i - 1] + 1);
}

type TimePart = { fixed: string[] } | { text: string };

function describeTime(minute: ParsedCronField, hour: ParsedCronField): TimePart {
  const fixedMinutes = !minute.star && minute.step === undefined;
  if (fixedMinutes && !hour.star && hour.step === undefined && minute.values.length * hour.values.length <= FIXED_TIME_LIMIT) {
    return { fixed: hour.values.flatMap((h) => minute.values.map((m) => clock(h, m))) };
  }
  if (fixedMinutes && hour.step !== undefined && minute.values.length === 1) {
    const m = minute.values[0];
    return { text: everyNth(hour.step, "hour", 24) + (m ? ` at :${String(m).padStart(2, "0")}` : "") };
  }

  let text: string;
  if (minute.star) text = "Every minute";
  else if (minute.step !== undefined) text = everyNth(minute.step, "minute", 60);
  else if (minute.values.length === 1 && minute.values[0] === 0) text = "Every hour";
  else text = `Every hour at ${joinAnd(minute.values.map((m) => `:${String(m).padStart(2, "0")}`))}`;

  if (hour.star) return { text };
  if (hour.step !== undefined) return { text: `${text} during every ${ordinal(hour.step)} hour` };
  const lastMinute = minute.values[minute.values.length - 1];
  const hours = hour.values;
  if (hours.length === 1) return { text: `${text} during the ${hourLabel(hours[0])} hour` };
  if (isContiguous(hours)) {
    return { text: `${text} from ${clock(hours[0], minute.values[0])} to ${clock(hours[hours.length - 1], lastMinute)}` };
  }
  return { text: `${text} during the ${joinAnd(hours.map(hourLabel))} hours` };
}

function weekdayNames(values: number[]): string {
  // Monday-first, so 1-5 reads "Monday through Friday" and Sunday sorts last.
  const mondayFirst = values.map((d) => (d + 6) % 7).sort((a, b) => a - b);
  return listRuns(mondayFirst, (d) => WEEKDAY_LABELS[(d + 1) % 7]);
}

function describeWeekdays(dow: ParsedCronField): { lead: string; suffix: string } {
  const plain = dow.values;
  if (!dow.specials.length && plain.join() === "1,2,3,4,5") return { lead: "Every weekday", suffix: "on weekdays" };
  const days = plain.length ? weekdayNames(plain) : "";
  if (!dow.specials.length) return { lead: `Every ${days}`, suffix: `on ${days}` };
  const items = joinAnd([...(days ? [days] : []), ...dow.specials]);
  return { lead: `On ${items}`, suffix: `on ${items}` };
}

function monthDayItems(dom: ParsedCronField): string {
  if (dom.step !== undefined) return `every ${ordinal(dom.step)} day`;
  const plain = dom.values.length ? [listRuns(dom.values, ordinal, (a, b) => `${a} through ${b}`)] : [];
  if (plain.length) plain[0] = `the ${plain[0]}`;
  return joinAnd([...plain, ...dom.specials]);
}

function monthNames(month: ParsedCronField): string {
  if (month.step !== undefined) return `every ${ordinal(month.step)} month`;
  return listRuns(month.values, (m) => MONTH_LABELS[m - 1]);
}

function describeDays(fields: Record<string, ParsedCronField>, dayAnd: boolean): { lead: string; suffix: string } {
  const { dayOfMonth: dom, month, dayOfWeek: dow } = fields;
  const monthScope = month.star ? "" : monthNames(month);
  const inMonths = monthScope ? ` in ${monthScope}` : "";
  const domRestricted = !dom.star;
  const dowRestricted = !dow.star;

  if (!domRestricted && !dowRestricted) {
    return { lead: `Every day${inMonths}`, suffix: inMonths.trim() };
  }
  if (!domRestricted) {
    const w = describeWeekdays(dow);
    return { lead: w.lead + inMonths, suffix: w.suffix + inMonths };
  }
  const days = monthDayItems(dom);
  if (!dowRestricted) {
    return {
      lead: `On ${days} of ${monthScope || "every month"}`,
      suffix: `on ${days} of the month${inMonths}`,
    };
  }
  const w = describeWeekdays(dow);
  if (dayAnd) {
    const when = w.suffix.replace(/^on /, "");
    return { lead: `On ${days} of the month when it is ${when}${inMonths}`, suffix: `on ${days} of the month when it is ${when}${inMonths}` };
  }
  const weekdayLead = w.lead.charAt(0).toLowerCase() + w.lead.slice(1);
  return {
    lead: `On ${days} of the month and ${weekdayLead.replace(/^on /, "")}${inMonths}`,
    suffix: `on ${days} of the month and ${w.suffix}${inMonths}`,
  };
}

/** Plain-language summary of a 5-field cron, or null when the expression is invalid. */
export function describeCron(expression: string): string | null {
  if (!isValidCron(expression)) return null;
  const result = parseCronFields(expression);
  if (!result.ok) return `Custom schedule (${expression.trim()})`;
  const { fields, dayAnd } = result.parsed;
  const time = describeTime(fields.minute, fields.hour);
  const days = describeDays(fields, dayAnd);
  if ("fixed" in time) return `${days.lead} at ${joinAnd(time.fixed)}`;
  return days.suffix ? `${time.text}, ${days.suffix}` : time.text;
}
