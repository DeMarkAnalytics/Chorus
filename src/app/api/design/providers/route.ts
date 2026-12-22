// GET /api/design/providers - registered design providers with the caller's own credential status.
import { NextRequest } from "next/server";
import { withErrorHandler } from "@/lib/api-handler";
import { errors, success } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import { getSecretBoxStatus } from "@/lib/secret-box";
import { listProviderConfigs } from "@/services/design-plugins/config.service";
import { connectionHintFor } from "@/services/design-plugins/connection.service";
import { UNLINKED, listOwnCredentialStatuses } from "@/services/design-plugins/credential.service";
import { hasDesignPermission, requireDesignPermission } from "@/services/design-plugins/permissions";
import { listDesignProviders } from "@/services/design-plugins/registry";

export const GET = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) return errors.unauthorized();
  if (auth.type !== "user" && auth.type !== "agent") return errors.forbidden("Only users and agents can use design providers");

  requireDesignPermission(auth, "read");
  const canConfigure = hasDesignPermission(auth, "admin");
  const [configs, credentials] = await Promise.all([listProviderConfigs(auth.companyUuid), listOwnCredentialStatuses(auth)]);

  const providers = listDesignProviders().map((provider) => {
    const stored = configs.get(provider.id);
    const enabled = stored?.enabled ?? false;
    return {
      id: provider.id,
      displayName: provider.displayName,
      capabilities: { ...provider.capabilities, listAssets: !!provider.listAssets },
      enabled,
      // Config holds admin-edited URLs only; it is shown to design admins.
      ...(canConfigure ? { config: stored?.config ?? {} } : {}),
      credential: credentials.get(provider.id) ?? UNLINKED,
      connection: enabled ? connectionHintFor(provider, auth.companyUuid, stored?.config ?? {}) : null,
    };
  });

  return success({ canConfigure, credentialStorage: getSecretBoxStatus().available, providers });
});
