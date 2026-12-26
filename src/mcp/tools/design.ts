import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentAuthContext } from "@/types/auth";
import { listAssets } from "@/services/design-plugins/assets.service";
import { listProviderConfigs } from "@/services/design-plugins/config.service";
import { connectionHintFor } from "@/services/design-plugins/connection.service";
import { UNLINKED, credentialNeedsServerAddress, listOwnCredentialStatuses } from "@/services/design-plugins/credential.service";
import { createAndLink, linkDesign, listLinks, unlinkDesign, type DesignLinkDto } from "@/services/design-plugins/link.service";
import { DESIGN_PERMISSIONS, requireDesignPermission } from "@/services/design-plugins/permissions";
import type { DesignFailure, DesignResult } from "@/services/design-plugins/provider";
import { listDesignProviders } from "@/services/design-plugins/registry";
import { openSession } from "@/services/design-plugins/session.service";
import { refreshLink, type DesignSnapshotDto } from "@/services/design-plugins/snapshot.service";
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

const REQUIRE_CREDENTIAL = { requireCredential: true };

// Best-effort, by parameter name: credential-bearing query/fragment parameters never reach an agent; others (node-id, design) stay.
const SENSITIVE_PARAM = /(token|secret|passw(or)?d|credentials?|signature|apikey|authorization)$|(^|[-_.])(sig|key|auth)$/i;
const isSensitive = (name: string) => SENSITIVE_PARAM.test(name) || /[a-z]Key$/.test(name);

function scrubUrl<T extends string | null | undefined>(value: T): T {
  if (typeof value !== "string") return value;
  try {
    const url = new URL(value);
    const dirtyQuery = [...url.searchParams.keys()].filter(isSensitive);
    const fragment = url.hash.slice(1).split("&");
    const dirtyFragment = fragment.some((part) => isSensitive(part.split("=")[0]));
    if (!dirtyQuery.length && !dirtyFragment) return value;
    for (const key of dirtyQuery) url.searchParams.delete(key);
    if (dirtyFragment) url.hash = fragment.filter((part) => !isSensitive(part.split("=")[0])).join("&");
    return url.toString() as T;
  } catch {
    return null as T;
  }
}

function withSaveTime(snapshot: DesignSnapshotDto | null) {
  if (!snapshot) return null;
  return { ...snapshot, saveTimeLabel: snapshot.sourceSavedAt ? `Design saved ${snapshot.sourceSavedAt}` : "Save time unknown" };
}

function scrubLink(link: DesignLinkDto) {
  return {
    ...link, url: scrubUrl(link.url),
    latestSnapshot: withSaveTime(link.latestSnapshot),
    pinnedSnapshot: withSaveTime(link.pinnedSnapshot),
  };
}

function scrubOutput(result: Record<string, unknown>) {
  const out = { ...result };
  if (out.link) out.link = scrubLink(out.link as DesignLinkDto);
  if (out.snapshot) out.snapshot = withSaveTime(out.snapshot as DesignSnapshotDto);
  if (typeof out.editorUrl === "string") out.editorUrl = scrubUrl(out.editorUrl);
  // A preview can carry its secret in an unnamed fragment, outside scrubUrl's parameter rules.
  if ("embedUrl" in out) out.embedUrl = null;
  return out;
}

// The agent has to confirm which server its token is for, so the hint says who gives it the address and never names it.
const SERVER_ADDRESS_HINT =
  " For this provider it also needs expectedBaseUrl: the server address exactly as Settings shows it, which the administrator gives you along with the grant. Don't take it from agentConnection.";

// Provider failures come back as results; `auth` also explains how the agent can store its own token.
function present<T extends object>(result: DesignResult<T>) {
  if (result.ok) return jsonResult(scrubOutput(result));
  const { code, message, providerId } = result;
  // The agent gets ok, code and message only.
  const failure = (text: string): DesignFailure => ({ ok: false, code, message: text });
  if (code !== "auth") return jsonResult(failure(message), true);
  const address = providerId && credentialNeedsServerAddress(providerId) ? SERVER_ADDRESS_HINT : "";
  return jsonResult(failure(`${message.replace(/[.\s]*$/, "")}. Ask your workspace administrator to arrange credential setup for this same agent. PUT /api/design/credentials/[providerId] requires design:admin, which your owner must have too, and only stores credentials for the caller.${address} Never pass tokens through MCP.`), true);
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
        capabilities: { ...provider.capabilities, listAssets: !!provider.listAssets },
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
      "(latestSnapshot and pinnedSnapshot). Both submission and approval pin snapshots. Check pinnedSnapshot.trigger === 'proposal_approve' before using the latest successful pin as approved. Use the imageUrl REST path to fetch " +
      "the image; bytes are never inline. imageReduced: true means the stored image is smaller than the design, so open the design for full detail.",
    inputSchema: z.object({
      proposalUuid: z.string().uuid().optional().describe("Proposal UUID"),
      documentUuid: z.string().uuid().optional().describe("Document UUID"),
      projectUuid: z.string().uuid().optional().describe("Project UUID"),
      page: collectionPageSchema,
      pageSize: z.number().int().positive().max(LINK_PAGE_SIZE).default(LINK_PAGE_SIZE),
    }),
  }), async ({ page, pageSize, ...scope }) => {
    const links = await listLinks(auth, scope);
    const rows = links.slice((page - 1) * pageSize, page * pageSize).map(scrubLink);
    return { content: [{ type: "text" as const, text: serializeBoundedCollection({ collectionKey: "links", rows, total: links.length, page, pageSize }) }] };
  });

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.read, "chorus_design_list_assets", collectionToolConfig({
    description: "List the frames a linked design file offers for linking. Pass a frame's externalId to chorus_design_link to link it separately. OpenPencil lists only the frames placed on a page or in a section; link a nested frame or a component there as '<file externalId>/<layer id>'.",
    inputSchema: z.object({
      linkUuid: linkUuidSchema,
      page: collectionPageSchema,
      pageSize: z.number().int().positive().max(LINK_PAGE_SIZE).default(LINK_PAGE_SIZE),
    }),
  }), async ({ linkUuid, page, pageSize }) => {
    const result = await listAssets(auth, linkUuid);
    if (!result.ok) return present(result);
    const rows = result.assets.slice((page - 1) * pageSize, page * pageSize);
    return { content: [{ type: "text" as const, text: serializeBoundedCollection({ collectionKey: "assets", rows, total: result.assets.length, page, pageSize }) }] };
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
  }, async (input) => present(await linkDesign(auth, input, REQUIRE_CREDENTIAL)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_create", {
    description:
      "Create a new design file in the provider's tool and link it to a proposal or document, using this agent's own credential. " +
      "Fails with code unsupported when the provider cannot create files. " + CANVAS_NOTE,
    inputSchema: z.object({
      providerId: providerIdSchema,
      title: z.string().min(1).max(200).describe("Title of the new design file"),
      ...targetFields,
    }),
  }, async (input) => present(await createAndLink(auth, input, REQUIRE_CREDENTIAL)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_unlink", {
    description: "Remove a design link and its snapshots from Chorus. The design file in the provider's tool is untouched.",
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => jsonResult({ ok: true, ...(await unlinkDesign(auth, linkUuid)) }));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_snapshot", {
    description:
      "Take a new unpinned snapshot of a linked design with this agent's own credential. Returns the source revision, save time when known, and an imageUrl REST path, never bytes. " +
      "imageReduced: true means the design was over a size limit and the stored image is smaller than the design.",
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => present(await refreshLink(auth, linkUuid, REQUIRE_CREDENTIAL)));

  registerPermissionedTool(server, auth, DESIGN_PERMISSIONS.write, "chorus_design_open_session", {
    description:
      "Open a linked design for live editing. Returns editorUrl, embedAvailable, and the provider's " +
      "agentConnection hint (null when none). Agents never receive a preview URL. " + CANVAS_NOTE,
    inputSchema: z.object({ linkUuid: linkUuidSchema }),
  }, async ({ linkUuid }) => present(await openSession(auth, linkUuid, REQUIRE_CREDENTIAL)));
}
