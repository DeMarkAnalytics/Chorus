import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import { requireProjectAccess } from "@/services/project-access.service";
import { isProviderEnabled, listProviderConfigs } from "@/services/design-plugins/config.service";
import { connectionHintFor } from "@/services/design-plugins/connection.service";
import { UNLINKED, credentialActorOf, getCredentialForActor, listOwnCredentialStatuses } from "@/services/design-plugins/credential.service";
import { createAndLink, linkDesign, listLinks, unlinkDesign } from "@/services/design-plugins/link.service";
import { loadLink } from "@/services/design-plugins/link-row";
import { DESIGN_PERMISSIONS, requireDesignPermission } from "@/services/design-plugins/permissions";
import type { DesignFailure, DesignResult } from "@/services/design-plugins/provider";
import { getDesignProvider, listDesignProviders } from "@/services/design-plugins/registry";
import { openSession } from "@/services/design-plugins/session.service";
import { refreshLink } from "@/services/design-plugins/snapshot.service";
import { collectionPageSchema, collectionToolConfig, enforceToolClassification, serializeBoundedCollection } from "./collection-contract";
import { registerPermissionedTool } from "./register-helpers";

const providerIdSchema = z.string().min(1).describe("Design provider id from chorus_design_list_providers");
const linkUuidSchema = z.string().uuid().describe("Design link UUID from chorus_design_list_links");
const targetFields = {
  proposalUuid: z.string().uuid().optional().describe("Proposal to attach the design to"),
  documentUuid: z.string().uuid().optional().describe("Document to attach the design to"),
};

const LINK_PAGE_SIZE = 20;

const CANVAS_NOTE =
  "To edit the canvas itself, connect to the design tool's own MCP server using the agentConnection hint " +
  "(serverName, url, auth, setup); Chorus only records links and snapshots.";

function jsonResult(value: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], ...(isError ? { isError: true } : {}) };
}

function authFailure(providerId: string, message: string): DesignFailure {
  return { ok: false, code: "auth", message: `${message.replace(/[.\s]*$/, "")}. A user or admin must store this agent's token for provider "${providerId}" with PUT /api/design/credentials/[providerId]; the token is never passed through MCP tools.` };
}

// The tool acts with the calling agent's own stored credential; without one nothing reaches the provider.
async function missingCredential(auth: AgentAuthContext, providerId: string): Promise<DesignFailure | null> {
  if (!getDesignProvider(providerId)) return { ok: false, code: "not_found", message: "Unknown design provider" };
  if (!(await isProviderEnabled(auth.companyUuid, providerId))) return { ok: false, code: "unsupported", message: "This design provider is not enabled for the workspace" };
  // Decrypts to prove the stored token is usable (expired and undecryptable rows read as absent); the value is not kept.
  const usable = (await getCredentialForActor(auth.companyUuid, providerId, credentialActorOf(auth))) !== undefined;
  return usable ? null : authFailure(providerId, `This agent has no usable ${providerId} design credential.`);
}

function present<T extends object>(result: DesignResult<T>, providerId: string) {
  if (result.ok) return jsonResult(result);
  return jsonResult(result.code === "auth" ? authFailure(providerId, result.message) : result, true);
}

// Runs a provider-calling service only when the agent has a credential for it.
async function withCredential<T extends object>(auth: AgentAuthContext, providerId: string, run: () => Promise<DesignResult<T>>) {
  const missing = await missingCredential(auth, providerId);
  return missing ? jsonResult(missing, true) : present(await run(), providerId);
}

// Same checks the service repeats, run early so the credential check cannot reveal a hidden link.
async function linkProvider(auth: AgentAuthContext, linkUuid: string): Promise<string> {
  requireDesignPermission(auth, "write");
  const link = await loadLink(auth.companyUuid, linkUuid);
  await requireProjectAccess(auth, link.projectUuid, "editor");
  return link.providerId;
}

export function registerDesignTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  const { companyUuid } = auth;

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.read, "chorus_design_list_providers", {
    description:
      "List design providers with their capabilities, whether the workspace enabled them, whether this agent has a credential " +
      "(status only, never the token) and each provider's agentConnection hint (null when none). " + CANVAS_NOTE,
    inputSchema: z.object({}),
  }, async () => {
    requireDesignPermission(auth, "read");
    const [configs, credentials] = await Promise.all([listProviderConfigs(companyUuid), listOwnCredentialStatuses(auth)]);
    const providers = listDesignProviders().map((provider) => {
      const stored = configs.get(provider.id);
      const enabled = stored?.enabled ?? false;
      return {
        id: provider.id,
        displayName: provider.displayName,
        capabilities: provider.capabilities,
        enabled,
        credential: credentials.get(provider.id) ?? UNLINKED,
        agentConnection: enabled ? connectionHintFor(provider, companyUuid, stored?.config ?? {}) : null,
      };
    });
    return jsonResult({ providers });
  });

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.read, "chorus_design_list_links", collectionToolConfig({
    description:
      "List design links on a proposal, a document or a whole project (give exactly one). Each link carries snapshot metadata " +
      "(latestSnapshot, and pinnedSnapshot = the approved snapshot build tasks should follow) with imageUrl as a REST path to fetch " +
      "the image; bytes are never inline.",
    inputSchema: z.object({
      proposalUuid: z.string().uuid().optional().describe("Proposal UUID"),
      documentUuid: z.string().uuid().optional().describe("Document UUID"),
      projectUuid: z.string().uuid().optional().describe("Project UUID"),
      page: collectionPageSchema,
      pageSize: z.number().int().positive().max(LINK_PAGE_SIZE).default(LINK_PAGE_SIZE),
    }),
  }), async ({ page, pageSize, ...scope }) => {
    const links = await listLinks(auth, scope);
    const rows = links.slice((page - 1) * pageSize, page * pageSize);
    return { content: [{ type: "text" as const, text: serializeBoundedCollection({ collectionKey: "links", rows, total: links.length, page, pageSize }) }] };
  });

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_link", {
    description:
      "Attach an existing design (a URL or id the provider can resolve) to a proposal or document, using this agent's own credential. " +
      "Linking the same asset twice returns the existing link. " + CANVAS_NOTE,
    inputSchema: z.object({
      providerId: providerIdSchema,
      urlOrId: z.string().min(1).max(2048).describe("Design URL or id"),
      ...targetFields,
    }),
  }, async (input) => withCredential(auth, input.providerId, () => linkDesign(auth, input)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_create", {
    description:
      "Create a new design file in the provider's tool and link it to a proposal or document, using this agent's own credential. " +
      "Fails with code unsupported when the provider cannot create files. " + CANVAS_NOTE,
    inputSchema: z.object({
      providerId: providerIdSchema,
      title: z.string().min(1).max(200).describe("Title of the new design file"),
      ...targetFields,
    }),
  }, async (input) => withCredential(auth, input.providerId, () => createAndLink(auth, input)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_unlink", {
    description: "Remove a design link and its snapshots from Chorus. The design file in the provider's tool is untouched.",
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => jsonResult({ ok: true, ...(await unlinkDesign(auth, linkUuid)) }));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_snapshot", {
    description:
      "Take a new unpinned snapshot of a linked design with this agent's own credential. Returns metadata and an imageUrl REST path, never bytes.",
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => withCredential(auth, await linkProvider(auth, linkUuid), () => refreshLink(auth, linkUuid)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_open_session", {
    description:
      "Open a linked design for live editing: returns editorUrl, embedUrl (null when the provider cannot embed) and the provider's " +
      "agentConnection hint (null when none). " + CANVAS_NOTE,
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => withCredential(auth, await linkProvider(auth, linkUuid), () => openSession(auth, linkUuid)));
}
