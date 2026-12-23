import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  externalEntityTypes,
  postExternal,
  readExternal,
  requireSlackDmAccess,
  resolveSlackRecipient,
  slackOutboundProvider,
  subscribeExternal,
  type ExternalAudit,
} from "@/services/external-comms/outbound";
import { writeExternalAudit } from "@/services/external-comms/audit";
import { requireSlackWorkspace } from "@/services/external-comms/routing";
import type { ExternalChannelProvider } from "@/services/external-comms/provider";
import type { AgentAuthContext } from "@/types/auth";
import {
  COLLECTION_TOOL_INVENTORY,
  MAX_COLLECTION_JSON_BYTES,
  collectionToolConfig,
  enforceToolClassification,
  truncatePreviewText,
} from "./collection-contract";

const channel = z.string().regex(/^[CGD][A-Z0-9]+$/).describe("Slack conversation ID");
const threadTs = z.string().regex(/^\d{1,13}\.\d{6}$/).describe("Slack thread root timestamp");
const entity = z.object({ type: z.enum(externalEntityTypes), uuid: z.uuid() }).strict();
const text = z.string().min(1).describe("Standard Markdown. A DM follows the length limit in Settings → Integrations (1,500 characters by default); a channel post can have 4,000. Slack mentions such as <@U0123> work.");
const readPage = {
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(COLLECTION_TOOL_INVENTORY.chorus_external_read_channel.maximumRows).default(15),
};

async function boundedRead(...args: Parameters<typeof readExternal>) {
  const page = await readExternal(...args);
  if (Buffer.byteLength(JSON.stringify(page, null, 2)) <= MAX_COLLECTION_JSON_BYTES) return page;

  // Keep Slack's page and cursor intact. Omitting rows would skip messages.
  const messages = page.messages.map(message => {
    const text = truncatePreviewText(message.text);
    return text === message.text ? message : { ...message, text, textTruncated: true };
  });
  const compact = { ...page, messages };
  if (Buffer.byteLength(JSON.stringify(compact, null, 2)) > MAX_COLLECTION_JSON_BYTES) {
    throw new Error("Slack history exceeds the MCP collection limit. Retry with a smaller limit.");
  }
  return compact;
}

export function registerExternalCommsTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  function register<Schema extends z.ZodObject>(
    action: string,
    config: { description: string; inputSchema: Schema; annotations?: ToolAnnotations; _meta?: Record<string, unknown> },
    run: (provider: ExternalChannelProvider, audit: ExternalAudit, input: z.output<Schema>) => Promise<object>,
  ) {
    // The SDK validates before calling the handler. Publish the real schema for
    // discovery and validate inside the handler so rejected calls are audited too.
    const { inputSchema, ...options } = config;
    const advertised = z.toJSONSchema(inputSchema, { io: "input" });
    server.registerTool(`chorus_external_${action}`, {
      ...options,
      inputSchema: z.looseObject({}).meta(advertised),
    }, async raw => {
      const audit: ExternalAudit = {
        channel: channel.safeParse(raw.channel).data ?? null,
        ts: threadTs.safeParse(raw.threadTs).data ?? null,
        permalink: null,
        entity: entity.safeParse(raw.entity).data ?? null,
      };
      let ok = false;
      try {
        const provider = slackOutboundProvider();
        const input = inputSchema.safeParse(raw);
        if (!input.success) throw new Error(`Invalid arguments for chorus_external_${action}: ${z.prettifyError(input.error)}`);
        await requireSlackWorkspace(auth.companyUuid);
        const targetChannel = channel.safeParse(input.data.channel).data;
        if (targetChannel?.startsWith("D")) {
          await requireSlackDmAccess(provider, auth, targetChannel, threadTs.safeParse(input.data.threadTs).data);
        }
        const result = await run(provider, audit, input.data);
        ok = true;
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Slack tool failed" }] };
      } finally {
        writeExternalAudit(action, auth.actorUuid, audit, ok);
      }
    });
  }

  register("post", {
    description: "Post to a Slack conversation the Chorus bot belongs to. An optional Chorus entity links replies back to that entity.",
    inputSchema: z.object({ channel, threadTs: threadTs.optional(), text, entity: entity.optional() }),
  }, (provider, audit, input) =>
    postExternal(provider, auth, { channel: input.channel, thread: input.threadTs }, input.text, audit));

  register("dm", {
    description: "Send a Slack DM from the Chorus bot to a Slack user ID or a mapped Chorus user UUID.",
    inputSchema: z.object({
      recipient: z.union([
        z.object({ slackUserId: z.string().regex(/^[UW][A-Z0-9]+$/) }).strict(),
        z.object({ chorusUserUuid: z.uuid() }).strict(),
      ]),
      text,
      entity: entity.optional(),
    }),
  }, async (provider, audit, input) => {
    const user = await resolveSlackRecipient(provider, auth, input.recipient);
    return postExternal(provider, auth, { user }, input.text, audit);
  });

  register("read_channel", collectionToolConfig({
    description: "Read a page of Slack conversation history the Chorus bot can access. Pass the returned cursor to read the next page.",
    annotations: { readOnlyHint: true },
    inputSchema: z.object({ channel, ...readPage }),
  }), (provider, audit, input) => boundedRead(provider, input, audit));

  register("read_thread", collectionToolConfig({
    description: "Read a page of a Slack thread the Chorus bot can access. Pass the returned cursor to read the next page.",
    annotations: { readOnlyHint: true },
    inputSchema: z.object({ channel, threadTs, ...readPage }),
  }), (provider, audit, input) =>
    boundedRead(provider, { channel: input.channel, thread: input.threadTs, limit: input.limit, cursor: input.cursor }, audit));

  register("subscribe_thread", {
    description: "Subscribe the calling agent and a Chorus entity to replies in an accessible Slack thread.",
    annotations: { idempotentHint: true },
    inputSchema: z.object({ channel, threadTs, entity }),
  }, async (provider, audit, input) => {
    const result = await subscribeExternal(provider, auth, input.channel, input.threadTs, input.entity);
    audit.permalink = await provider.permalink(result.channel, result.ts).catch(() => null);
    return { ...result, permalink: audit.permalink };
  });
}
