import logger from "@/lib/logger";
import type { AgentConnectionHint, DesignProvider } from "./provider";
import { getProviderConfig } from "./config.service";
import { getDesignProvider } from "./registry";

const log = logger.child({ module: "design-plugins" });

// Pure and secret-free: the provider sees the stored config only, never a credential.
export function connectionHintFor(provider: DesignProvider, companyUuid: string, config: Record<string, unknown>): AgentConnectionHint | null {
  try {
    return provider.agentConnection?.({ companyUuid, config, signal: new AbortController().signal }) ?? null;
  } catch (err) {
    log.error({ err, providerId: provider.id }, "Design provider agentConnection failed");
    return null;
  }
}

export async function agentConnectionFor(companyUuid: string, providerId: string): Promise<AgentConnectionHint | null> {
  const provider = getDesignProvider(providerId);
  if (!provider) return null;
  const { enabled, config } = await getProviderConfig(companyUuid, providerId);
  return enabled ? connectionHintFor(provider, companyUuid, config) : null;
}
