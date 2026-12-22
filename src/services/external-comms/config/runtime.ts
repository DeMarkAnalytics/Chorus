import type { FieldProblems, Problem } from "./problems";

// A prepared change: nothing is swapped until commit(); discard() abandons it.
export interface PreparedReload {
  commit(): void | Promise<void>;
  discard(): void | Promise<void>;
}

export interface ProviderConfigRuntime {
  // Validates against the live service (e.g. token checks) and throws ConfigReloadError if it cannot take the config.
  prepare(next: Record<string, unknown>, previous: Record<string, unknown>, companyUuid: string): Promise<PreparedReload>;
}

export class ConfigReloadError extends Error {
  constructor(readonly problem: Problem, readonly fields: FieldProblems = {}) {
    super(problem.message);
    this.name = "ConfigReloadError";
  }
}

const runtimes = new Map<string, ProviderConfigRuntime>();

export function registerConfigRuntime(providerId: string, runtime: ProviderConfigRuntime): void {
  runtimes.set(providerId, runtime);
}

export function getConfigRuntime(providerId: string): ProviderConfigRuntime | undefined {
  return runtimes.get(providerId);
}
