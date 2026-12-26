import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  chooseProvider,
  externalEntityTypes,
  postExternal,
  readExternal,
  requireDirectMessageAccess,
  requireId,
  resolveRecipient,
  runningProvider,
  subscribeExternal,
  type ExternalAudit,
} from "@/services/external-comms/outbound";
import { writeExternalAudit } from "@/services/external-comms/audit";
import { getProviderHealth } from "@/services/external-comms/health";
import { providerModule } from "@/services/external-comms/registry";
import { requireWorkspace } from "@/services/external-comms/routing";
import { ExternalThreadUnavailable, ReplayRateLimited, type ExternalChannelProvider } from "@/services/external-comms/provider";
import type { AgentAuthContext } from "@/types/auth";
import {
  COLLECTION_TOOL_INVENTORY,
  MAX_COLLECTION_JSON_BYTES,
  collectionToolConfig,
  enforceToolClassification,
  truncatePreviewText,
} from "./collection-contract";

const provider = z.string().min(1).optional()
  .describe("Provider ID, such as \"slack\". Needed only when more than one provider is enabled.");
const id = z.string().min(1).max(200);
const channel = id.describe("Conversation ID, in the provider's own format");
const thread = id.describe("ID of the message that starts the thread");
const entity = z.strictObject({ type: z.enum(externalEntityTypes), uuid: z.uuid() });
const text = z.string().min(1).max(4_000)
  .describe("Markdown: bold, links, headings and code. Mention a person with @[Name](external:<externalUserId>).");
const readPage = {
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(COLLECTION_TOOL_INVENTORY.chorus_external_read_channel.maximumRows).default(15),
};

function errorText(error: unknown, providerId?: string | null) {
  const name = providerId && providerModule(providerId).displayName;
  // These two do not know which provider threw them.
  if (name && error instanceof ReplayRateLimited) return `${name} rate-limited this call`;
  if (name && error instanceof ExternalThreadUnavailable) return `This ${name} thread is unavailable`;
  return error instanceof Error ? error.message : "External communications tool failed";
}

async function boundedRead(...args: Parameters<typeof readExternal>) {
  const page = await readExternal(...args);
  if (Buffer.byteLength(JSON.stringify(page, null, 2)) <= MAX_COLLECTION_JSON_BYTES) return page;

  // Keep the provider's page and cursor intact. Omitting rows would skip messages.
  const messages = page.messages.map(message => {
    const text = truncatePreviewText(message.text);
    return text === message.text ? message : { ...message, text, textTruncated: true };
  });
  const compact = { ...page, messages };
  if (Buffer.byteLength(JSON.stringify(compact, null, 2)) > MAX_COLLECTION_JSON_BYTES) {
    const { displayName } = providerModule(args[0].id);
    throw new Error(`${displayName} history exceeds the MCP collection limit. Retry with a smaller limit.`);
  }
  return compact;
}

export function registerExternalCommsTools(server: McpServer, auth: AgentAuthContext): void {
  server = enforceToolClassification(server);
  function register<Shape extends z.ZodRawShape>(
    action: string,
    config: { description: string; inputSchema: Shape; annotations?: ToolAnnotations; _meta?: Record<string, unknown> },
    run: (provider: ExternalChannelProvider, audit: ExternalAudit, input: z.output<z.ZodObject<Shape>>) => Promise<object>,
  ) {
    // The SDK validates before calling the handler. Publish the real schema for
    // discovery and validate inside the handler so rejected calls are audited too.
    const { inputSchema: shape, ...options } = config;
    const inputSchema = z.strictObject({ ...shape, provider });
    const advertised = z.toJSONSchema(inputSchema, { io: "input" });
    server.registerTool(`chorus_external_${action}`, {
      ...options,
      inputSchema: z.looseObject({}).meta(advertised),
    }, async raw => {
      const audit: ExternalAudit = {
        provider: null, channel: null, ts: null, permalink: null, entity: entity.safeParse(raw.entity).data ?? null,
      };
      let ok = false;
      try {
        const chosen = await chooseProvider(auth.companyUuid, typeof raw.provider === "string" ? raw.provider : undefined);
        audit.provider = chosen.id;
        const running = runningProvider(chosen);
        // The audit holds only well-formed IDs, because a wrong input can be private text.
        const wellFormed = (kind: "conversation" | "message", value: unknown) =>
          typeof value === "string" && !running.idProblem(kind, value) ? value : null;
        audit.channel = wellFormed("conversation", raw.channel);
        audit.ts = wellFormed("message", raw.thread);
        const parsed = inputSchema.safeParse(raw);
        if (!parsed.success) throw new Error(`Invalid arguments for chorus_external_${action}: ${z.prettifyError(parsed.error)}`);
        await requireWorkspace(running.id, auth.companyUuid);
        const target = parsed.data as { channel?: string; thread?: string };
        if (target.channel) requireId(running, "conversation", "channel", target.channel);
        if (target.thread) requireId(running, "message", "thread", target.thread);
        if (target.channel && await running.isDirectMessage(target.channel)) {
          await requireDirectMessageAccess(running, auth, target.channel, target.thread);
        }
        const result = await run(running, audit, parsed.data as z.output<z.ZodObject<Shape>>);
        ok = true;
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: errorText(error, audit.provider) }] };
      } finally {
        writeExternalAudit(action, auth.actorUuid, audit, ok);
      }
    });
  }

  register("post", {
    description: "Post Markdown to a conversation the Chorus bot belongs to on an external provider. An optional Chorus entity links replies back to that entity.",
    inputSchema: { channel, thread: thread.optional(), text, entity: entity.optional() },
  }, (provider, audit, input) =>
    postExternal(provider, auth, { channel: input.channel, thread: input.thread }, input.text, audit));

  register("dm", {
    description: "Send a direct message in Markdown from the Chorus bot to a user of an external provider, by their ID there or by a mapped Chorus user UUID.",
    inputSchema: {
      recipient: z.union([
        z.strictObject({ externalUserId: id.describe("User ID, in the provider's own format") }),
        z.strictObject({ chorusUserUuid: z.uuid() }),
      ], { error: "Pass one valid externalUserId or chorusUserUuid, and nothing else" }),
      text,
      entity: entity.optional(),
    },
  }, async (provider, audit, input) => {
    const user = await resolveRecipient(provider, auth, input.recipient);
    return postExternal(provider, auth, { user }, input.text, audit);
  });

  register("read_channel", collectionToolConfig({
    description: "Read a page of conversation history the Chorus bot can access on an external provider. Message text is in the provider's own markup. Pass the returned cursor to read the next page.",
    annotations: { readOnlyHint: true },
    inputSchema: { channel, ...readPage },
  }), (provider, audit, input) =>
    boundedRead(provider, { channel: input.channel, limit: input.limit, cursor: input.cursor }, audit));

  register("read_thread", collectionToolConfig({
    description: "Read a page of a thread the Chorus bot can access on an external provider. Message text is in the provider's own markup. Pass the returned cursor to read the next page.",
    annotations: { readOnlyHint: true },
    inputSchema: { channel, thread, ...readPage },
  }), (provider, audit, input) =>
    boundedRead(provider, { channel: input.channel, thread: input.thread, limit: input.limit, cursor: input.cursor }, audit));

  register("subscribe_thread", {
    description: "Subscribe the calling agent and a Chorus entity to replies in an accessible thread on an external provider.",
    annotations: { idempotentHint: true },
    inputSchema: { channel, thread, entity },
  }, (provider, audit, input) => subscribeExternal(provider, auth, input.channel, input.thread, input.entity, audit));

  server.registerTool("chorus_external_health", {
    description: "Check an external provider's inbound and outbound health, including last event age, recent connection errors, and the last client rebuild.",
    inputSchema: z.strictObject({ provider }),
  }, async input => {
    const health = await chooseProvider(auth.companyUuid, input.provider)
      .then(({ id }) => getProviderHealth(id, auth), error => ({ error: errorText(error) }));
    return { isError: "error" in health, content: [{ type: "text", text: JSON.stringify(health, null, 2) }] };
  });
}
