// GET /api/design/providers - registered design providers with the caller's own credential status.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { getSecretBoxStatus } from "@/lib/secret-box";
import { listProviderConfigs } from "@/services/design-plugins/config.service";
import { agentConnectionFor } from "@/services/design-plugins/connection.service";
import { listOwnCredentialStatuses } from "@/services/design-plugins/credential.service";
import { listDesignProviders } from "@/services/design-plugins/registry";

export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (auth.type !== "user" && auth.type !== "agent") return errors.forbidden("Only users and agents can use design providers");

  const canConfigure = auth.type === "user" && (auth as { workspaceAdmin?: boolean }).workspaceAdmin === true;
  const [configs, credentials] = await Promise.all([listProviderConfigs(auth.companyUuid), listOwnCredentialStatuses(auth)]);

  const providers = await Promise.all(listDesignProviders().map(async (provider) => {
    const stored = configs.get(provider.id);
    const enabled = stored?.enabled ?? false;
    return {
      id: provider.id,
      displayName: provider.displayName,
      capabilities: provider.capabilities,
      enabled,
      // Config holds admin-edited URLs only; it is shown to workspace admins.
      ...(canConfigure ? { config: stored?.config ?? {} } : {}),
      credential: credentials.get(provider.id) ?? { linked: false, scope: null, expiresAt: null, updatedAt: null },
      connection: enabled ? await agentConnectionFor(auth.companyUuid, provider.id) : null,
    };
  }));

  return success({ canConfigure, credentialStorage: getSecretBoxStatus().available, providers });
});
