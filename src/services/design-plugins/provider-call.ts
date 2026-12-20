import { getCredentialForActor } from "./credential.service";
import { getProviderConfig } from "./config.service";
import type { CredentialActor } from "./credential-cleanup";
import { DesignProviderError, toDesignResult, type DesignProvider, type DesignResult, type ProviderContext } from "./provider";
import { getDesignProvider } from "./registry";

export const DESIGN_PROVIDER_TIMEOUT_MS = 30_000;

export interface ProviderCallScope {
  companyUuid: string;
  providerId: string;
  // Credential candidates in order; the first one with a usable token wins.
  actors: CredentialActor[];
}

// One provider call with the company config and the actor's credential, bounded by DESIGN_PROVIDER_TIMEOUT_MS
// even when the provider ignores ctx.signal. Provider failures come back as a DesignResult, never a throw.
export async function callDesignProvider<T extends object>(
  scope: ProviderCallScope,
  run: (provider: DesignProvider, ctx: ProviderContext) => Promise<T>,
): Promise<DesignResult<T>> {
  const provider = getDesignProvider(scope.providerId);
  if (!provider) return { ok: false, code: "not_found", message: "Unknown design provider" };
  const { enabled, config } = await getProviderConfig(scope.companyUuid, scope.providerId);
  if (!enabled) return { ok: false, code: "unsupported", message: "This design provider is not enabled for the workspace" };

  let credential: string | undefined;
  for (const actor of scope.actors) {
    credential = await getCredentialForActor(scope.companyUuid, scope.providerId, actor);
    if (credential) break;
  }

  const controller = new AbortController();
  const ctx: ProviderContext = { companyUuid: scope.companyUuid, config, credential, signal: controller.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DesignProviderError("timeout", "Design provider timed out"));
    }, DESIGN_PROVIDER_TIMEOUT_MS);
  });
  try {
    return await toDesignResult(() => Promise.race([run(provider, ctx), timeout]));
  } finally {
    clearTimeout(timer);
  }
}

// Provider-supplied URLs become hrefs and iframe sources, so only plain http(s) without credentials survives.
export function httpUrlOrNull(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const { protocol, username, password } = new URL(value);
    return (protocol === "https:" || protocol === "http:") && !username && !password ? value : null;
  } catch {
    return null;
  }
}
