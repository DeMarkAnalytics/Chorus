// Every problem the config API reports: a stable code for clients to translate, its parameters, and the English message.
// The UI translates a code with the i18n key `integrations.serverErrors.<code>`; parameter names match its ICU arguments.
export interface ProblemRef {
  code: string;
  params?: Record<string, string | number>;
}

declare const defined: unique symbol;
// Only defineProblems can make one, so every code the API returns is in `problemTemplates`.
export interface Problem extends ProblemRef {
  message: string;
  readonly [defined]: true;
}

export type FieldProblems = Record<string, Problem>;

type ParamNames<T extends string> = T extends `${string}{${infer Name}}${infer Rest}` ? Name | ParamNames<Rest> : never;
type ParamArgs<T extends string> = [ParamNames<T>] extends [never] ? [] : [params: Record<ParamNames<T>, string | number>];

// code -> English template, for the test that every code has a string in every locale.
export const problemTemplates = new Map<string, string>();

// Providers declare their own codes under a prefix (`slack.required`). Never pass a rejected key or token as a parameter.
export function defineProblems<const T extends Record<string, string>>(prefix: string, templates: T) {
  for (const [name, template] of Object.entries(templates)) problemTemplates.set(prefix + name, template);
  return <N extends keyof T & string>(name: N, ...[params]: ParamArgs<T[N]>): Problem => {
    const values = params as ProblemRef["params"];
    const message = templates[name].replace(/\{(\w+)\}/g, (_, key: string) => String(values![key]));
    return { code: prefix + name, ...(values && { params: values }), message } as Problem;
  };
}

export const configProblem = defineProblems("", {
  // Whole request
  unauthenticated: "Authentication required",
  adminRequired: "Workspace admin access required",
  notAvailable: "This integration is not available to this workspace",
  unknownProvider: "Unknown provider",
  invalidJson: "Invalid JSON body",
  noChanges: "Provide fields to change",
  conflict: "The configuration changed while saving; reload and retry",
  envOverride: "A field is set by the environment and cannot be changed here",
  secretsUnavailable: "CHORUS_SECRETS_KEY is not set, so secrets cannot be stored",
  invalidConfig: "Invalid configuration",
  unknownField: "Unknown field",
  // One field
  notBoolean: "Must be true or false",
  notString: "Must be a string",
  notNumber: "Must be a number",
  notObject: "Must be an object",
  emptyObject: "Must be a non-empty object",
  empty: "Must not be empty",
  invalidFormat: "Invalid format",
  invalidKey: "Invalid key",
  tooLong: "Must be at most {max} characters",
  wholeNumber: "Must be a whole number",
  tooSmall: "Must be at least {min}",
  tooLarge: "Must be at most {max}",
  tooManyEntries: "Must have at most {max} entries",
  keyTooLong: "Key is too long",
  valueNotString: "Value for {key} must be a string",
  invalidValue: "Invalid value for {key}",
  envSet: "Set by the {name} environment variable; change it in the deployment environment",
  secretsKeyMissing: "CHORUS_SECRETS_KEY is not set",
});

/** A provider's `prepare` throws this when its service does not accept the settings. Nothing is saved. */
export class ConfigReloadError extends Error {
  constructor(readonly problem: Problem, readonly fields: FieldProblems = {}) {
    super(problem.message);
    this.name = "ConfigReloadError";
  }
}

const ref = ({ code, params }: Problem): ProblemRef => ({ code, ...(params && { params }) });
const mapValues = <T>(problems: FieldProblems, pick: (problem: Problem) => T) =>
  Object.fromEntries(Object.entries(problems).map(([key, problem]) => [key, pick(problem)]));

// `error.details` of a config API error. `errors` keeps the English messages; `problems` has the same keys.
export function problemDetails(problem: Problem, fields?: FieldProblems) {
  return {
    problem: ref(problem),
    ...(fields && { errors: mapValues(fields, field => field.message), problems: mapValues(fields, ref) }),
  };
}
