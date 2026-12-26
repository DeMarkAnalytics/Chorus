import { configProblem, type FieldProblems, type Problem } from "./problems";

// Provider-declared settings: a provider exports a field list and the config API, validation and UI all derive from it.
export type FieldType = "bool" | "string" | "number" | "duration" | "map" | "secret";

export interface ConfigField {
  key: string;
  type: FieldType;
  labelKey: string;
  helpKey: string;
  // i18n key stem of the form section the UI groups this field under.
  section?: string;
  // What a map's values identify, so the UI can offer a picker.
  mapValue?: "user";
  default?: unknown;
  // Env var that overrides the stored value; `fromEnv` converts its text (default: by `type`).
  envVar?: string;
  fromEnv?: (raw: string) => unknown;
  // number/duration bounds (duration is milliseconds); string `pattern`; map key/value patterns.
  maxLength?: number;
  min?: number;
  max?: number;
  integer?: boolean;
  pattern?: RegExp;
  // Reported when `pattern` or `keyPattern` does not match.
  patternProblem?: Problem;
  keyPattern?: RegExp;
  valuePattern?: RegExp;
  // The value lives in a provider-owned table (see `ProviderConfigDeclaration.tables`), not the config row.
  table?: boolean;
}

// Marks a stored secret that exists but cannot be decrypted (key missing or changed): counts as set, has no usable value.
export const UNREADABLE = Symbol("unreadable");
export const MAX_STRING_LENGTH = 512;
export const MAX_MAP_ENTRIES = 500;

export type FieldSource = "env" | "stored" | "default";

const errorType = (error: unknown) => error instanceof Error ? error.name : "unknown error";

/** Stands in for an error of a provider's own code. That one's message could quote a secret, and this one reaches agents and logs. */
export function safeReadError(what: string, error: unknown): Error {
  return new Error(`${what} could not be read (${errorType(error)})`);
}

/** The same for a provider's checks on a save, which are handed the plain secrets. */
export function safeCheckError(what: string, error: unknown): Error {
  return new Error(`${what} could not be checked (${errorType(error)})`);
}

function isMissingEnv(raw: string | undefined): raw is undefined | "" {
  return raw === undefined || raw.trim() === "";
}

function envValue(field: ConfigField, raw: string): unknown {
  if (field.fromEnv) {
    try {
      return field.fromEnv(raw);
    } catch (error) {
      throw safeReadError(field.envVar!, error);
    }
  }
  switch (field.type) {
    case "bool": return raw.trim() === "true";
    case "number": case "duration": return raw.trim() === "" ? NaN : Number(raw);
    default: return raw;
  }
}

export function envOverride(field: ConfigField, env: NodeJS.ProcessEnv = process.env): { value: unknown } | undefined {
  const raw = field.envVar ? env[field.envVar] : undefined;
  return field.envVar && !isMissingEnv(raw) ? { value: envValue(field, raw) } : undefined;
}

// Returns the problem, or undefined when `value` is acceptable for `field`.
export function validateField(field: ConfigField, value: unknown): Problem | undefined {
  switch (field.type) {
    case "bool":
      return typeof value === "boolean" ? undefined : configProblem("notBoolean");
    case "string":
    case "secret":
      if (typeof value !== "string") return configProblem("notString");
      if (value.length > (field.maxLength ?? MAX_STRING_LENGTH)) return configProblem("tooLong", { max: field.maxLength ?? MAX_STRING_LENGTH });
      if (field.type === "secret" && value.trim() === "") return configProblem("empty");
      return field.pattern && value !== "" && !field.pattern.test(value) ? field.patternProblem ?? configProblem("invalidFormat") : undefined;
    case "number":
    case "duration": {
      if (typeof value !== "number" || !Number.isFinite(value)) return configProblem("notNumber");
      if ((field.integer || field.type === "duration") && !Number.isInteger(value)) return configProblem("wholeNumber");
      if (field.min !== undefined && value < field.min) return configProblem("tooSmall", { min: field.min });
      if (field.max !== undefined && value > field.max) return configProblem("tooLarge", { max: field.max });
      return undefined;
    }
    case "map": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return configProblem("notObject");
      if (Object.keys(value).length > MAX_MAP_ENTRIES) return configProblem("tooManyEntries", { max: MAX_MAP_ENTRIES });
      for (const [key, entry] of Object.entries(value)) {
        // Never echo a rejected or unchecked key: a token pasted here by mistake would reach the response and the logs.
        if (key.length > MAX_STRING_LENGTH) return configProblem("keyTooLong");
        if (field.keyPattern && !field.keyPattern.test(key)) return field.patternProblem ?? configProblem("invalidKey");
        if (typeof entry !== "string") return field.keyPattern ? configProblem("valueNotString", { key }) : configProblem("notString");
        if (field.valuePattern && !field.valuePattern.test(entry)) return field.keyPattern ? configProblem("invalidValue", { key }) : configProblem("invalidFormat");
      }
      return undefined;
    }
  }
}

/** Source of a UUID pattern; use it with the `i` flag. */
export const UUID_PATTERN = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";

export interface ProviderConfigDeclaration {
  fields: ConfigField[];
  // Cross-field checks on the effective config (env + stored + defaults).
  validate?(values: Record<string, unknown>): FieldProblems;
  // Read/write hooks for `table` fields, so existing rows stay the single source of truth.
  tables?: Record<string, TableField>;
  // Async checks on the fields being written, e.g. that referenced entities belong to the saving company.
  checkWrites?(companyUuid: string, written: Record<string, unknown>, db: unknown): Promise<FieldProblems>;
  // Checks changed credentials with the live service before a save. Throws ConfigReloadError to refuse the save.
  prepare?(next: Record<string, unknown>, previous: Record<string, unknown>): Promise<void>;
}

export interface TableField {
  read(companyUuid: string, db: unknown): Promise<unknown>;
  write(companyUuid: string, value: unknown, db: unknown): Promise<void>;
  // Async checks that need the database (e.g. that mapped users exist).
  validate?(companyUuid: string, value: unknown, db: unknown): Promise<Problem | undefined>;
}

export interface StoredConfig {
  values: Record<string, unknown>;
  // field key -> plaintext secret. Never leaves the service layer.
  secrets: Record<string, string | typeof UNREADABLE>;
}

export interface ResolvedField {
  field: ConfigField;
  value: unknown;
  source: FieldSource;
  isSet: boolean;
}

// Effective value = env var if set, else stored value, else default.
export function resolveFields(declaration: ProviderConfigDeclaration, stored: StoredConfig, env: NodeJS.ProcessEnv = process.env): ResolvedField[] {
  return declaration.fields.map(field => {
    const fromEnv = envOverride(field, env);
    if (fromEnv) return { field, value: fromEnv.value, source: "env", isSet: true };
    const secret = field.type === "secret";
    const bag = secret ? stored.secrets : stored.values;
    if (field.key in bag) return { field, value: bag[field.key], source: "stored", isSet: true };
    return { field, value: field.default, source: "default", isSet: field.default !== undefined };
  });
}

export function effectiveValues(resolved: ResolvedField[]): Record<string, unknown> {
  return Object.fromEntries(resolved.map(({ field, value }) => [field.key, value]));
}

// Per-field problems for the whole effective config. Unset optional fields pass; the declaration's cross-field check decides what is required.
export function validateResolved(declaration: ProviderConfigDeclaration, resolved: ResolvedField[]): FieldProblems {
  const problems: FieldProblems = {};
  for (const { field, value, isSet } of resolved) {
    if (!isSet || value === UNREADABLE) continue;
    const problem = validateField(field, value);
    if (problem) problems[field.key] = problem;
  }
  // Cross-field checks always run, so a per-field problem cannot hide them; a field's own problem wins.
  return { ...declaration.validate?.(effectiveValues(resolved)), ...problems };
}

export interface FieldView extends Pick<ConfigField, "section" | "envVar" | "mapValue" | "min" | "max"> {
  key: string;
  type: FieldType;
  labelKey: string;
  helpKey: string;
  source: FieldSource;
  readOnly: boolean;
  // Absent for secrets, which only report isSet.
  value?: unknown;
  isSet?: boolean;
  default?: unknown;
}

export function toFieldView({ field, value, source, isSet }: ResolvedField): FieldView {
  const view: FieldView = {
    key: field.key, type: field.type, labelKey: field.labelKey, helpKey: field.helpKey,
    source, readOnly: source === "env",
    section: field.section, envVar: field.envVar, mapValue: field.mapValue, min: field.min, max: field.max,
  };
  if (field.type === "secret") view.isSet = isSet;
  else {
    view.value = value;
    if (field.default !== undefined) view.default = field.default;
  }
  return view;
}
