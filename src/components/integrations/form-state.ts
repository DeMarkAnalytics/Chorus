import { formatDuration, parseDuration } from "@/lib/duration";
import type { FieldView } from "@/services/external-comms/config/schema";

export interface MapRow { id: number; key: string; value: string }
// Secrets are absent until the admin opens the replace input; every other field has a draft.
// null is a stored secret staged for removal.
export type Draft = boolean | string | MapRow[] | null;
export type Drafts = Record<string, Draft>;
export type LocalError =
  | { code: "duration" | "number" | "mapIncomplete" | "secretEmpty" }
  | { code: "between"; min: string; max: string }
  | { code: "mapDuplicate"; key: string };

let nextRowId = 0;
export const newRow = (key = "", value = ""): MapRow => ({ id: ++nextRowId, key, value });

export const asText = (field: FieldView, value: unknown) =>
  field.type === "duration" && typeof value === "number" && Number.isFinite(value) ? formatDuration(value) : value == null ? "" : String(value);

export function initialDrafts(fields: FieldView[]): Drafts {
  const drafts: Drafts = {};
  for (const field of fields) {
    if (field.type === "secret") continue;
    if (field.type === "bool") drafts[field.key] = field.value === true;
    else if (field.type === "map") drafts[field.key] = Object.entries((field.value ?? {}) as Record<string, string>).map(([key, value]) => newRow(key, value));
    else drafts[field.key] = asText(field, field.value);
  }
  return drafts;
}

function readNumber(field: FieldView, text: string): { value: number } | { error: LocalError } {
  const value = field.type === "duration" ? parseDuration(text) : Number(text);
  if (value === undefined || !Number.isFinite(value)) return { error: { code: field.type === "duration" ? "duration" : "number" } };
  const { min, max } = field;
  if (min !== undefined && max !== undefined && (value < min || value > max)) {
    return { error: { code: "between", min: asText(field, min), max: asText(field, max) } };
  }
  return { value };
}

function readMap(rows: MapRow[]): { value: Record<string, string> } | { error: LocalError } {
  const entries = rows.map(row => [row.key.trim(), row.value.trim()] as const).filter(([key, value]) => key || value);
  if (entries.some(([key, value]) => !key || !value)) return { error: { code: "mapIncomplete" } };
  const seen = new Set<string>();
  for (const [key] of entries) {
    if (seen.has(key)) return { error: { code: "mapDuplicate", key } };
    seen.add(key);
  }
  return { value: Object.fromEntries(entries) };
}

const sameMap = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

// Only changed fields are sent. Emptied text clears the saved value (null), which brings back the default.
export function buildPatch(fields: FieldView[], drafts: Drafts): { patch: Record<string, unknown>; errors: Record<string, LocalError> } {
  const patch: Record<string, unknown> = {};
  const errors: Record<string, LocalError> = {};
  for (const field of fields) {
    const draft = drafts[field.key];
    if (field.readOnly || draft === undefined) continue;
    if (draft === null) {
      if (field.type === "secret") patch[field.key] = null;
    } else if (field.type === "bool") {
      if (draft !== (field.value === true)) patch[field.key] = draft;
    } else if (field.type === "map") {
      const result = readMap(draft as MapRow[]);
      if ("error" in result) errors[field.key] = result.error;
      else if (!sameMap(result.value, (field.value ?? {}) as Record<string, string>)) patch[field.key] = result.value;
    } else {
      const text = (draft as string).trim();
      if (field.type === "secret") {
        if (text) patch[field.key] = text;
        else errors[field.key] = { code: "secretEmpty" };
      } else if (text !== asText(field, field.value)) {
        if (!text) {
          if (field.source === "stored") patch[field.key] = null;
        } else if (field.type === "string") patch[field.key] = text;
        else {
          const result = readNumber(field, text);
          if ("error" in result) errors[field.key] = result.error;
          else if (result.value !== field.value) patch[field.key] = result.value;
        }
      }
    }
  }
  return { patch, errors };
}
