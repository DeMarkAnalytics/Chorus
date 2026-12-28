import { SocketModeClient } from "@slack/socket-mode";
import { WebAPIPlatformError, WebAPIRateLimitedError, WebClient, type WebClientOptions } from "@slack/web-api";
import logger from "@/lib/logger";
import type { ConfigValues } from "../../settings";
import { ExternalThreadUnavailable, ReplayRateLimited } from "../../provider";
import { agentEmoji, isSlackDm, slackPlatform, slackTime } from "./platform";
import { slackTokens } from "./settings";
import { SPLIT_SPAN_MS, hasMetadata, isNear, messageMetadata, partRoute, postedParts, sentMessage, sentParts, sentRoute, wasSentWith } from "./split";
import { isRecord, slackRichText } from "./text";
import type {
  ExternalChannelProvider,
  ExternalMessage,
  ExternalProviderHealth,
  InboundReceiver,
  ProviderLifecycle,
  ReadPage,
  ReadRequest,
  SendRequest,
  SentMessage,
  Subscription,
} from "../../provider";

interface SlackEventBody {
  event?: unknown;
  team_id?: unknown;
  context_team_id?: unknown;
  authorizations?: unknown;
}

interface SlackEnvelope {
  type: string;
  body?: SlackEventBody;
  ack(): Promise<void>;
}

interface SlackBotIdentity {
  userId: string;
  teamId: string;
  botId?: string;
}

interface SlackSocket {
  on(event: "slack_event", listener: (envelope: SlackEnvelope) => void): unknown;
  on(event: "connected" | "disconnected", listener: () => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  start(): Promise<unknown>;
  disconnect(): Promise<void>;
}

interface SlackProviderOptions {
  appToken: string;
  botToken: string;
  subscribe(request: Subscription): Promise<void>;
  webOptions?: WebClientOptions;
  createSocket?: () => SlackSocket;
  onOutbound?: (result: NonNullable<ExternalProviderHealth["lastOutbound"]>) => Promise<void>;
}

const log = logger.child({ module: "external-comms.slack" });
const messageSubtypes = new Set(["file_share", "me_message", "thread_broadcast", "reply_broadcast"]);
const timeCursorPrefix = "time:";
const requestTimeoutMs = 10_000;
const connectionTimeoutMs = 20_000;
// Slack can partially succeed on internal or fatal errors. Only documented
// request rejections are safe to discard without checking for a receipt.
const definitePostRejections = new Set([
  "access_denied", "accesslimited", "account_inactive", "app_access_restricted",
  "cannot_reply_to_message", "channel_not_found", "ekm_access_denied", "enterprise_is_restricted",
  "invalid_arg_name", "invalid_arguments", "invalid_array_arg", "invalid_auth", "invalid_form_data",
  "invalid_metadata_format", "invalid_metadata_schema", "invalid_post_type",
  "is_archived", "message_limit_exceeded", "metadata_too_large", "missing_argument", "missing_scope",
  "no_permission", "no_text", "not_allowed_token_type", "not_authed", "not_in_channel",
  "rate_limited", "ratelimited", "restricted_action", "restricted_action_non_threadable_channel",
  "restricted_action_read_only_channel", "restricted_action_thread_locked", "restricted_action_thread_only_channel",
  "send_on_behalf_not_allowed", "team_access_not_granted", "token_expired", "token_revoked",
]);

function isBotAuthor(message: { user?: unknown; bot_id?: unknown }, bot: { userId: string; botId?: string }): boolean {
  return message.user === bot.userId || (bot.botId !== undefined && message.bot_id === bot.botId);
}

function matchesBotInstallation(body: SlackEventBody, bot: SlackBotIdentity): boolean {
  // In a shared channel, Slack's context workspace can differ from the event's origin.
  if ((body.context_team_id ?? body.team_id) !== bot.teamId) return false;
  if (body.authorizations === undefined) return true;
  return Array.isArray(body.authorizations) && body.authorizations.some(entry =>
    isRecord(entry) && entry.team_id === bot.teamId && entry.user_id === bot.userId,
  );
}

function isMissingSlackThread(error: unknown): boolean {
  return error instanceof WebAPIPlatformError &&
    (error.data.error === "thread_not_found" || error.data.error === "message_not_found");
}

function throwThreadError(channel: string, thread: string | undefined, error: unknown): never {
  if (thread && isMissingSlackThread(error)) throw new ExternalThreadUnavailable(channel, thread);
  throw error;
}

function messageFromSlack(raw: Record<string, unknown>, channel: string, root?: string): ExternalMessage | undefined {
  const ts = raw.ts;
  if (typeof ts !== "string") return;

  const originalAt = slackTime(ts);
  if (!Number.isFinite(originalAt.getTime())) return;
  const fraction = ts.split(".")[1] ?? "";
  const originalAtMicros = String(BigInt(+originalAt) * BigInt(1_000) + BigInt(fraction.padEnd(6, "0").slice(3)));

  const thread = typeof raw.thread_ts === "string" ? raw.thread_ts : root;
  const user = typeof raw.user === "string" ? raw.user : undefined;
  const text = typeof raw.text === "string" ? raw.text : "";
  const files = Array.isArray(raw.files) ? raw.files : [];
  const links = files.filter(isRecord).flatMap(file => typeof file.permalink === "string" ? [file.permalink] : []);
  return {
    channel, ts, originalAt, originalAtMicros,
    thread: thread === ts ? undefined : thread,
    user,
    directMessage: raw.channel_type === "im" || isSlackDm(channel),
    text: [text, ...links].filter(Boolean).join("\n"),
    replyCount: typeof raw.reply_count === "number" ? raw.reply_count : undefined,
    authorName: typeof raw.username === "string" ? raw.username : undefined,
    botId: typeof raw.bot_id === "string" ? raw.bot_id : undefined,
    raw,
  };
}

// For reads only: inbound replies become comments and gate answers, so their text must stay what the person typed.
function withRichText(message: ExternalMessage): ExternalMessage {
  if (typeof message.raw.text === "string" && message.raw.text.trim()) return message;
  return { ...message, text: [slackRichText(message.raw), message.text.trim()].filter(Boolean).join("\n") };
}

function isInbound(raw: Record<string, unknown>, botUser: string): boolean {
  if (raw.bot_id || raw.user === botUser || typeof raw.user !== "string") return false;
  return raw.subtype === undefined || (typeof raw.subtype === "string" && messageSubtypes.has(raw.subtype));
}

export class SlackProvider implements ExternalChannelProvider {
  readonly id = "slack";
  readonly capabilities = slackPlatform.capabilities;
  readonly text = slackPlatform.text;
  readonly idProblem = slackPlatform.idProblem;
  readonly isDirectMessage = slackPlatform.isDirectMessage;
  readonly messageTime = slackPlatform.messageTime;
  readonly positionAt = slackPlatform.positionAt;
  private web: WebClient;
  private appToken: string;
  private readonly requestOptions: WebClientOptions;
  private readonly createSocket: () => SlackSocket;
  private readonly saveSubscription: SlackProviderOptions["subscribe"];
  private readonly receivers = new Set<InboundReceiver>();
  private state: ExternalProviderHealth = { connected: false };
  private socket?: SlackSocket;
  private closing?: Promise<void>;
  private botIdentity?: Promise<SlackBotIdentity>;
  private readonly retryAt = new Map<string, number>();
  private readonly onOutbound?: SlackProviderOptions["onOutbound"];

  constructor({ appToken, botToken, subscribe, webOptions, createSocket, onOutbound }: SlackProviderOptions) {
    const requestOptions = {
      timeout: requestTimeoutMs,
      rejectRateLimitedCalls: true,
      retryConfig: { retries: 0 },
    };
    this.requestOptions = { ...requestOptions, ...webOptions };
    this.web = new WebClient(botToken, this.requestOptions);
    this.appToken = appToken;
    this.saveSubscription = subscribe;
    this.onOutbound = onOutbound;
    this.createSocket = createSocket ?? (() => new SocketModeClient({
      appToken: this.appToken,
      // Slack's automatic refresh overlaps connections. The owner reconnects after close.
      autoReconnectEnabled: false,
      clientOptions: requestOptions,
    }));
  }

  // Subscriptions are stored by the queue, so they survive a token change.
  configure(values: ConfigValues): void {
    const { appToken, botToken } = slackTokens(values);
    if (!appToken || !botToken) throw new Error("Slack needs an app token and a bot token");
    this.web = new WebClient(botToken, this.requestOptions);
    this.appToken = appToken;
    this.botIdentity = undefined;
  }

  async connect(lifecycle: ProviderLifecycle): Promise<void> {
    if (this.socket) throw new Error("Slack Socket Mode is already running");

    const socket = this.createSocket();
    this.socket = socket;
    socket.on("connected", () => {
      if (this.socket !== socket || this.closing) return;
      this.state.connected = true;
      lifecycle.connected();
    });
    socket.on("disconnected", () => {
      if (this.socket !== socket) return;
      this.state.connected = false;
      if (this.closing) return;
      this.socket = undefined;
      lifecycle.disconnected();
    });
    socket.on("error", error => {
      if (this.socket === socket && !this.closing) lifecycle.error(error);
    });
    socket.on("slack_event", envelope => {
      if (this.socket !== socket || this.closing) return;
      const ack = () => envelope.ack().catch(error => {
        if (this.socket === socket && !this.closing) lifecycle.error(error);
        throw error;
      });
      void this.receive({ ...envelope, ack }).catch(() => {
        log.warn("Could not persist or acknowledge a Slack envelope");
      });
    });

    try {
      await this.getBotUser();
      if (this.socket !== socket || this.closing) throw new Error("Slack Socket Mode start was cancelled");
      let timeout: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          socket.start(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Slack Socket Mode handshake timed out")), connectionTimeoutMs);
            timeout.unref();
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    } catch (error) {
      if (this.socket === socket) await this.disconnect();
      throw error;
    }
  }

  disconnect(): Promise<void> {
    if (this.closing) return this.closing;
    const socket = this.socket;
    if (!socket) return Promise.resolve();

    this.closing = Promise.resolve()
      .then(() => socket.disconnect())
      .then(() => {
        this.socket = undefined;
        this.state.connected = false;
      })
      .finally(() => { this.closing = undefined; });
    return this.closing;
  }

  onInbound(receiver: InboundReceiver): () => void {
    this.receivers.add(receiver);
    return () => { this.receivers.delete(receiver); };
  }

  health(): ExternalProviderHealth {
    return { ...this.state };
  }

  subscribe(request: Subscription): Promise<void> {
    return this.saveSubscription(request);
  }

  send({ destination, text, displayName, iconUrl, sendId, route }: SendRequest): Promise<SentMessage> {
    return this.recordOutbound(async () => {
      const conversation = "user" in destination
        ? { channel: await this.resolveDirectMessage(destination.user) }
        : destination;
      const sent = await this.replayCall("chat.postMessage", () => this.web.chat.postMessage({
        channel: conversation.channel,
        thread_ts: conversation.thread,
        text,
        username: displayName,
        ...(iconUrl ? { icon_url: iconUrl } : { icon_emoji: displayName === undefined ? undefined : agentEmoji(displayName) }),
        metadata: messageMetadata(text, sendId, route),
      })).catch(error => throwThreadError(conversation.channel, conversation.thread, error));
      if (!sent.channel || !sent.ts) throw new Error("Slack did not return a posted message ID");
      return sentMessage(sent.channel, postedParts(sent, sent.ts), conversation.thread);
    });
  }

  isDefinitiveSendRejection(error: unknown): boolean {
    return error instanceof WebAPIRateLimitedError ||
      (error instanceof WebAPIPlatformError && typeof error.data.error === "string" &&
        definitePostRejections.has(error.data.error));
  }

  async ownThreadRoute({ channel, thread }: { channel: string; thread: string }) {
    const bot = await this.getBotIdentity();
    const page = await this.replayCall("conversations.replies", () =>
      this.web.conversations.replies({ channel, ts: thread, limit: 1, include_all_metadata: true }),
    ).catch(error => {
      if (isMissingSlackThread(error)) return;
      throw error;
    });
    const root = page?.messages?.[0];
    if (!isRecord(root) || root.ts !== thread || !isBotAuthor(root, bot)) return;
    if (hasMetadata(root)) return sentRoute(root);
    const part = messageFromSlack(root, channel);
    return part && partRoute(part, await this.ownMessagesAround(part, bot));
  }

  /** Our messages that may be parts of the same split message. Nothing when there are too many messages to be sure. */
  private async ownMessagesAround({ channel, originalAt }: ExternalMessage, bot: SlackBotIdentity): Promise<ExternalMessage[] | undefined> {
    const position = (offset: number) => ((+originalAt + offset) / 1_000).toFixed(6);
    const { messages, cursor } = await this.replayCall("conversations.history", () => this.readPage({
      channel, after: position(-SPLIT_SPAN_MS - 1), cursor: timeCursorPrefix + position(SPLIT_SPAN_MS + 1), limit: 200,
    }));
    return cursor ? undefined : messages.filter(({ raw }) => isBotAuthor(raw, bot));
  }

  async findRelayedMessage({ channel, thread, after, sendId }: ReadRequest & { sendId: string }) {
    const bot = await this.getBotIdentity();
    const method = thread ? "conversations.replies" : "conversations.history";
    const seen = new Set<string>();
    const own: ExternalMessage[] = [];
    // Enough for the other parts, and for messages that could be confused with them.
    const span = 3 * SPLIT_SPAN_MS;
    let receipt: ExternalMessage | undefined;
    let cursor: string | undefined;
    do {
      const page = await this.replayCall(method, () => this.readPage({ channel, thread, after, cursor }))
        .catch(error => throwThreadError(channel, thread, error));
      const ours = page.messages.filter(message => isBotAuthor(message.raw, bot));
      own.push(...ours);
      receipt ??= ours.find(message => wasSentWith(message, sendId));
      const last = page.messages.at(-1);
      if (receipt && last && !isNear(last, receipt, span)) break;
      cursor = page.cursor;
      if (cursor && seen.has(cursor)) throw new Error("Slack relay history returned a repeated cursor");
      if (cursor) seen.add(cursor);
    } while (cursor);
    if (!receipt) return;
    return sentMessage(channel, sentParts(sendId, own.filter(message => isNear(message, receipt, span))), thread);
  }

  async userDisplayName(user: string): Promise<string | undefined> {
    const result = await this.web.users.info({ user });
    return result.user?.profile?.display_name || result.user?.real_name || result.user?.name;
  }

  async openDirectMessage(user: string, { reportOutboundFailure = false } = {}): Promise<string> {
    try {
      return await this.replayCall("conversations.open", () => this.resolveDirectMessage(user));
    } catch (error) {
      if (reportOutboundFailure) await this.setOutbound(false);
      throw error;
    }
  }

  read(request: ReadRequest): Promise<ReadPage> {
    return this.recordOutbound(async () => {
      const page = await this.readPage(request);
      return { ...page, messages: page.messages.map(withRichText) };
    });
  }

  async readInbound(request: ReadRequest): Promise<ReadPage> {
    const botUser = await this.getBotUser();
    const method = request.thread ? "conversations.replies" : "conversations.history";
    return this.replayCall(method, () => this.readPage(request, botUser))
      .catch(error => throwThreadError(request.channel, request.thread, error));
  }

  private async replayCall<T>(method: string, operation: () => Promise<T>): Promise<T> {
    const retryAt = this.retryAt.get(method) ?? 0;
    if (Date.now() < retryAt) throw new ReplayRateLimited(retryAt);
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof WebAPIRateLimitedError) || !Number.isFinite(error.retryAfter) || error.retryAfter < 0) throw error;
      const next = Date.now() + error.retryAfter * 1_000;
      this.retryAt.set(method, next);
      throw new ReplayRateLimited(next);
    }
  }

  private async readPage(request: ReadRequest, botUser?: string): Promise<ReadPage> {
    const { channel, thread, after, cursor, limit } = request;
    const boundary = cursor?.startsWith(timeCursorPrefix) ? cursor.slice(timeCursorPrefix.length) : undefined;
    const args = {
      channel,
      cursor: boundary === undefined ? cursor : undefined,
      oldest: thread ? boundary ?? after : after,
      latest: thread ? undefined : boundary,
      limit,
      include_all_metadata: true,
    };
    const page = thread
      ? await this.web.conversations.replies({ ...args, ts: thread })
      : await this.web.conversations.history(args);
    const messages = (page.messages ?? []).flatMap(raw => {
      if (!isRecord(raw) || (botUser && !isInbound(raw, botUser))) return [];
      const message = messageFromSlack(raw, channel, thread);
      if (!message || (botUser && message.thread !== thread)) return [];
      return [message];
    });
    const nextCursor = page.response_metadata?.next_cursor;
    if (nextCursor && boundary === undefined) return { messages, cursor: nextCursor };
    if (!nextCursor && !page.has_more) return { messages };

    // Slack also paginates by time when a result window has no next cursor.
    const lastTs = page.messages?.at(-1)?.ts;
    if (!lastTs || lastTs === boundary) throw new Error("Slack returned an incomplete history page");
    return { messages, cursor: timeCursorPrefix + lastTs };
  }

  permalink(channel: string, ts: string): Promise<string> {
    return this.recordOutbound(async () => {
      const result = await this.web.chat.getPermalink({ channel, message_ts: ts });
      if (!result.permalink) throw new Error("Slack did not return a message permalink");
      return result.permalink;
    });
  }

  private async resolveDirectMessage(user: string): Promise<string> {
    const opened = await this.web.conversations.open({ users: user });
    if (!opened.channel?.id || !isSlackDm(opened.channel.id)) throw new Error("Slack did not return a direct message channel");
    return opened.channel.id;
  }

  private async getBotUser(): Promise<string> {
    return (await this.getBotIdentity()).userId;
  }

  private getBotIdentity() {
    this.botIdentity ??= this.web.auth.test({}).then(({ user_id, team_id, bot_id }) => {
      if (!user_id || !team_id) throw new Error("Slack did not identify the bot's workspace installation");
      return { userId: user_id, teamId: team_id, botId: bot_id };
    }).catch(error => {
      this.botIdentity = undefined;
      throw error;
    });
    return this.botIdentity;
  }

  private async receive(envelope: SlackEnvelope): Promise<void> {
    const { body } = envelope;
    const event = body?.event;
    if (envelope.type !== "events_api" || !body || !isRecord(event) || event.type !== "message" || typeof event.channel !== "string") {
      await envelope.ack();
      return;
    }
    const bot = await this.getBotIdentity();
    if (!matchesBotInstallation(body, bot)) {
      await envelope.ack();
      return;
    }
    if (event.subtype === "message_changed") {
      log.info({ channel: event.channel, ts: event.ts }, "Ignored Slack message edit");
    }

    const message = isInbound(event, bot.userId) && messageFromSlack(event, event.channel);
    if (message) {
      if (!this.receivers.size) throw new Error("Slack inbound receiver is missing");
      await Promise.all(Array.from(this.receivers, receiver => receiver(message)));
      this.state.lastInboundAt = new Date();
    }
    await envelope.ack();
  }

  private async setOutbound(ok: boolean): Promise<void> {
    const result = { at: new Date(), ok };
    this.state.lastOutbound = result;
    await this.onOutbound?.(result).catch(() => log.warn("Could not record outbound Slack health"));
  }

  private async recordOutbound<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      await this.setOutbound(true);
      return result;
    } catch (error) {
      await this.setOutbound(false);
      throw error;
    }
  }
}

const authErrors = new Set(["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired", "not_allowed_token_type", "missing_scope"]);

export class SlackTokenRejected extends Error {
  constructor(readonly field: "appToken" | "botToken") {
    super(`Slack rejected ${field}`);
  }
}

// Checks both tokens against Slack without touching the running provider.
export async function verifySlackTokens({ appToken, botToken }: { appToken: string; botToken: string }, webOptions?: WebClientOptions): Promise<void> {
  const options = { timeout: requestTimeoutMs, retryConfig: { retries: 0 }, ...webOptions };
  // Only a Slack answer means the token is bad; network errors and rate limits are rethrown.
  const rejected = (field: "appToken" | "botToken") => (error: unknown) => {
    throw error instanceof WebAPIPlatformError && authErrors.has(String(error.data.error)) ? new SlackTokenRejected(field) : error;
  };
  await new WebClient(botToken, options).auth.test().catch(rejected("botToken"));
  await new WebClient(appToken, options).apps.connections.open().catch(rejected("appToken"));
}
