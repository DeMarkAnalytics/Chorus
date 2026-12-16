import { SocketModeClient } from "@slack/socket-mode";
import { WebAPIRateLimitedError, WebClient, type WebClientOptions } from "@slack/web-api";
import logger from "@/lib/logger";
import { ReplayRateLimited } from "./provider";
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
} from "./provider";

interface SlackEnvelope {
  type: string;
  body?: { event?: unknown };
  ack(): Promise<void>;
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
const timestampPattern = /^(\d{1,13})(?:\.(\d{1,6}))?$/;
const messageSubtypes = new Set(["file_share", "me_message", "thread_broadcast", "reply_broadcast"]);
const timeCursorPrefix = "time:";
const requestTimeoutMs = 10_000;
const connectionTimeoutMs = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageFromSlack(raw: Record<string, unknown>, channel: string, root?: string): ExternalMessage | undefined {
  const ts = raw.ts;
  if (typeof ts !== "string") return;

  const time = timestampPattern.exec(ts);
  if (!time) return;

  const [, seconds, fraction = ""] = time;
  const originalAt = new Date(Number(seconds) * 1000 + Number(fraction.padEnd(3, "0").slice(0, 3)));
  if (!Number.isFinite(originalAt.getTime())) return;

  const thread = typeof raw.thread_ts === "string" ? raw.thread_ts : root;
  const user = typeof raw.user === "string" ? raw.user : undefined;
  const text = typeof raw.text === "string" ? raw.text : "";
  const files = Array.isArray(raw.files) ? raw.files : [];
  const links = files.filter(isRecord).flatMap(file => typeof file.permalink === "string" ? [file.permalink] : []);
  return {
    channel, ts, originalAt,
    thread: thread === ts ? undefined : thread,
    user,
    text: [text, ...links].filter(Boolean).join("\n"),
    raw,
  };
}

function isInbound(raw: Record<string, unknown>, botUser: string): boolean {
  if (raw.bot_id || raw.user === botUser || typeof raw.user !== "string") return false;
  return raw.subtype === undefined || (typeof raw.subtype === "string" && messageSubtypes.has(raw.subtype));
}

export class SlackProvider implements ExternalChannelProvider {
  readonly id = "slack";
  private readonly web: WebClient;
  private readonly createSocket: () => SlackSocket;
  private readonly saveSubscription: SlackProviderOptions["subscribe"];
  private readonly receivers = new Set<InboundReceiver>();
  private state: ExternalProviderHealth = { connected: false };
  private socket?: SlackSocket;
  private closing?: Promise<void>;
  private botUser?: Promise<string>;
  private readonly retryAt = new Map<string, number>();
  private readonly onOutbound?: SlackProviderOptions["onOutbound"];

  constructor({ appToken, botToken, subscribe, webOptions, createSocket, onOutbound }: SlackProviderOptions) {
    const requestOptions = {
      timeout: requestTimeoutMs,
      rejectRateLimitedCalls: true,
      retryConfig: { retries: 0 },
    };
    this.web = new WebClient(botToken, { ...requestOptions, ...webOptions });
    this.saveSubscription = subscribe;
    this.onOutbound = onOutbound;
    this.createSocket = createSocket ?? (() => new SocketModeClient({
      appToken,
      // Slack's automatic refresh overlaps connections. The owner reconnects after close.
      autoReconnectEnabled: false,
      clientOptions: requestOptions,
    }));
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

  send({ destination, text, displayName, iconUrl, metadata }: SendRequest): Promise<SentMessage> {
    return this.recordOutbound(async () => {
      const conversation = "user" in destination
        ? { channel: await this.resolveDirectMessage(destination.user) }
        : destination;
      const sent = await this.web.chat.postMessage({
        channel: conversation.channel,
        thread_ts: conversation.thread,
        text,
        username: displayName,
        icon_url: iconUrl,
        metadata: metadata && { event_type: metadata.type, event_payload: metadata.payload },
      });
      if (!sent.channel || !sent.ts) throw new Error("Slack did not return a posted message ID");
      return { channel: sent.channel, ts: sent.ts };
    });
  }

  openDirectMessage(user: string): Promise<string> {
    return this.replayCall("conversations.open", () => this.resolveDirectMessage(user));
  }

  read(request: ReadRequest): Promise<ReadPage> {
    return this.recordOutbound(() => this.readPage(request));
  }

  async readInbound(request: ReadRequest): Promise<ReadPage> {
    const botUser = await this.getBotUser();
    const method = request.thread ? "conversations.replies" : "conversations.history";
    return this.replayCall(method, () => this.readPage(request, botUser));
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
    if (!opened.channel?.id?.startsWith("D")) throw new Error("Slack did not return a direct message channel");
    return opened.channel.id;
  }

  private getBotUser(): Promise<string> {
    this.botUser ??= this.web.auth.test({}).then(({ user_id }) => {
      if (!user_id) throw new Error("Slack did not return the bot user ID");
      return user_id;
    }).catch(error => {
      this.botUser = undefined;
      throw error;
    });
    return this.botUser;
  }

  private async receive(envelope: SlackEnvelope): Promise<void> {
    const event = envelope.body?.event;
    if (envelope.type !== "events_api" || !isRecord(event) || event.type !== "message" || typeof event.channel !== "string") {
      await envelope.ack();
      return;
    }
    if (event.subtype === "message_changed") {
      log.info({ channel: event.channel, ts: event.ts }, "Ignored Slack message edit");
    }

    const message = isInbound(event, await this.getBotUser()) && messageFromSlack(event, event.channel);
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
