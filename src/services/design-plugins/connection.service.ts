import logger from "@/lib/logger";
import type { AgentConnectionHint } from "./provider";
import { getProviderConfig } from "./config.service";
import { getDesignProvider } from "./registry";

const log = logger.child({ module: "design-plugins" });

// Pure and secret-free: the provider sees the stored config only, never a credential.
export async function agentConnectionFor(companyUuid: string, providerId: string): Promise<AgentConnectionHint | null> {
  const provider = getDesignProvider(providerId);
  if (!provider?.agentConnection) return null;
  const { enabled, config } = await getProviderConfig(companyUuid, providerId);
  if (!enabled) return null;
  try {
    return provider.agentConnection({ companyUuid, config, signal: new AbortController().signal });
  } catch (err) {
    log.error({ err, providerId }, "Design provider agentConnection failed");
    return null;
  }
}
