import { providerCredential } from "./credential.service";
import { getProviderConfig } from "./config.service";
import type { CredentialActor } from "./credential-cleanup";
import { DesignProviderError, toDesignResult, type DesignProvider, type DesignResult, type ProviderContext } from "./provider";
import { getDesignProvider } from "./registry";

export const DESIGN_PROVIDER_TIMEOUT_MS = 30_000;
export const DESIGN_RENDER_INTERACTIVE_TIMEOUT_MS = 60_000;
export const DESIGN_RENDER_PIN_TIMEOUT_MS = 120_000;

export interface ProviderCallScope {
  companyUuid: string;
  providerId: string;
  // Credential candidates in order; the first one with a usable token wins.
  actors: CredentialActor[];
  // Fail with `auth`, before the provider runs, when no actor has a usable credential.
  requireCredential?: boolean;
  timeoutMs?: number;
}

// The deadline still applies when a provider ignores ctx.signal.
export async function callDesignProvider<T extends object>(
  scope: ProviderCallScope,
  run: (provider: DesignProvider, ctx: ProviderContext) => Promise<T>,
): Promise<DesignResult<T>> {
  const provider = getDesignProvider(scope.providerId);
  if (!provider) return { ok: false, code: "not_found", message: "Unknown design provider" };
  const { enabled, config } = await getProviderConfig(scope.companyUuid, scope.providerId);
  if (!enabled) return { ok: false, code: "unsupported", message: "This design provider is not enabled for the workspace" };

  let credential: Awaited<ReturnType<typeof providerCredential>>;
  for (const actor of scope.actors) {
    credential = await providerCredential(scope.companyUuid, scope.providerId, actor, config);
    if (credential) break;
  }

  if (scope.requireCredential && !credential) {
    return { ok: false, code: "auth", providerId: scope.providerId, message: `No usable credential is stored for the ${scope.providerId} design provider` };
  }

  const result = await toDesignResult(() => withProviderTimeout((signal) => run(provider, {
    companyUuid: scope.companyUuid, config, credential: credential?.token, credentialScope: credential?.scope, signal,
  }), scope.timeoutMs));
  return !result.ok && result.code === "auth" ? { ...result, providerId: scope.providerId } : result;
}

export async function withProviderTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs = DESIGN_PROVIDER_TIMEOUT_MS): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DesignProviderError("timeout", "Design provider timed out"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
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
