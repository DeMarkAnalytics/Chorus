import type { ProviderConfigDeclaration } from "./config/schema";
import type { CommonSettings, ConfigValues } from "./settings";

export const EXTERNAL_ACTOR_KIND = "external_comms";

export interface Conversation {
  channel: string;
  thread?: string;
}

/** In a direct message without threads, `thread` is the message that this one quotes. */
export interface ExternalMessage extends Conversation {
  /** The message ID. In one channel, its threads included, IDs must sort as text in the order they were sent, in any database
   * collation: give numeric IDs a fixed length. */
  ts: string;
  originalAt: Date;
  /** Provider send time in decimal epoch microseconds when available. */
  originalAtMicros?: string;
  user?: string;
  directMessage: boolean;
  text: string;
  replyCount?: number;
  /** The name a bot posted under. */
  authorName?: string;
  botId?: string;
  /** The platform's own record. Only the provider reads it. */
  raw: Record<string, unknown>;
}

export interface ReadRequest extends Conversation {
  /** Only messages whose ID sorts after this one: a message ID, or a position from `positionAt`. Without it, the whole conversation:
   * `read` gets none, and a replay of the admin's direct messages can have none. `findRelayedMessage` gets one with the same meaning. */
  after?: string;
  /** The `cursor` of the page before. An agent can pass any text here, so never use it as an address or to choose the conversation. */
  cursor?: string;
  /** How many messages the caller wants on a page. A replay leaves it to the provider. */
  limit?: number;
}

// A production build has several copies of this module, and a provider made by one can run in the loops of another.
// So `instanceof` looks for a mark that all copies share.
const RATE_LIMITED = Symbol.for("chorus.external-comms.rate-limited");
const THREAD_UNAVAILABLE = Symbol.for("chorus.external-comms.thread-unavailable");
const hasMark = (value: unknown, mark: symbol) => typeof value === "object" && value !== null && mark in value;

export class ReplayRateLimited extends Error {
  readonly [RATE_LIMITED] = true;
  static [Symbol.hasInstance](value: unknown): value is ReplayRateLimited {
    return hasMark(value, RATE_LIMITED);
  }

  constructor(readonly retryAt: number) {
    super("The provider rate-limited this call");
  }
}

export class ExternalThreadUnavailable extends Error {
  readonly [THREAD_UNAVAILABLE] = true;
  static [Symbol.hasInstance](value: unknown): value is ExternalThreadUnavailable {
    return hasMark(value, THREAD_UNAVAILABLE);
  }

  constructor(readonly channel: string, readonly thread: string) {
    super("This thread is unavailable");
  }
}

export interface ReadPage {
  messages: ExternalMessage[];
  /** Set when there is another page. In one replay, each page needs a different one. */
  cursor?: string;
}

export interface SendRequest {
  destination: Conversation | { user: string };
  /** Built with `text`. Chorus's own words and line breaks between the parts are plain and not escaped. */
  text: string;
  /** The agent to show as the author. Not used without `agentIdentity`. */
  displayName?: string;
  iconUrl?: string;
  /** Chorus's ID for this send, for `findRelayedMessage`. Not used without `sendReceipts`. */
  sendId?: string;
  /** What the message is about, for `ownThreadRoute`. Left out for a user notice. */
  route?: MessageRoute;
}

export interface MessageRoute {
  agentUuid: string;
  entityType?: string;
  entityUuid?: string;
}

export interface ProviderCapabilities {
  /** Direct messages have threads. */
  directMessageThreads: boolean;
  /** A message can show an agent's name and icon as its author. */
  agentIdentity: boolean;
  /** `findRelayedMessage` exists and can tell whether an earlier send arrived. */
  sendReceipts: boolean;
  /** The longest text the platform accepts, counted in its own markup. */
  maxTextLength: number;
}

/** `conversation` is a channel or direct message, `message` also names a thread by its first message. */
export type ExternalIdKind = "conversation" | "message" | "user";

/** Builds the platform's markup. Every argument named `markup` or `label` is markup already. */
export interface ProviderText {
  /** Converts Markdown. A mention of a Chorus person or agent becomes "@" and the name, and never pings.
   * With `mentions`, `@[Name](external:<user ID>)` outside fenced code and backticks pings that user of the platform, and an ID in another
   * format throws. Without it, that form stays as typed. */
  body(markdown: string, options?: { mentions?: boolean }): string;
  /** Shows text as it was typed. */
  literal(text: string): string;
  /** Like `literal`, and web addresses do not become links. */
  literalWithoutLinks(text: string): string;
  bold(markup: string): string;
  italic(markup: string): string;
  /** `markup` is one line. */
  quote(markup: string): string;
  link(url: string, label: string): string;
  errorMark: string;
}

export interface SentMessage {
  channel: string;
  /** The first part, when the platform split the text into several messages. */
  ts: string;
  /** The IDs of the other parts that can start a thread. */
  laterParts?: string[];
}

export interface SubscriptionRoute {
  companyUuid: string;
  agentUuid: string;
  entityType: string;
  entityUuid: string;
}

export interface Subscription extends Conversation {
  thread: string;
  route?: SubscriptionRoute;
}

export interface ExternalProviderHealth {
  connected: boolean;
  lastInboundAt?: Date;
  lastOutbound?: { at: Date; ok: boolean };
}

export type InboundReceiver = (message: ExternalMessage) => Promise<void>;

/** What a live connection reports to core. */
export interface ProviderLifecycle {
  /** Inbound messages are processed only after this call. */
  connected(): void;
  /** The connection was lost. Core reconnects and replays, and tells the admins when that takes minutes. Not for a `disconnect()` that core asked for. */
  disconnected(): void;
  /** A connection error. Many in a short time make core reconnect. */
  error(error: unknown): void;
}

export interface ExternalChannelProvider {
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  readonly text: ProviderText;
  /** The format an ID of this kind must have, in words that follow "use", when `id` has another one. */
  idProblem(kind: ExternalIdKind, id: string): string | undefined;
  /** Rejects when it cannot tell. The tool call that asked is then refused. */
  isDirectMessage(channel: string): Promise<boolean>;
  messageTime(id: string): Date;
  /** A position for `after` that comes before every message sent from this time on. */
  positionAt(date: Date): string;
  /** Opens one live connection, and rejects when it cannot. Core does all reconnecting, so switch off the SDK's own. */
  connect(lifecycle: ProviderLifecycle): Promise<void>;
  /** Also called when nothing is connected. */
  disconnect(): Promise<void>;
  /** Takes new credentials. Sends and reads use them at once, the live connection from the next `connect()`. */
  configure(values: ConfigValues): void;
  send(request: SendRequest): Promise<SentMessage>;
  /** The platform certainly did not accept the message. Core already knows this of `ReplayRateLimited` and `ExternalThreadUnavailable`. */
  isDefinitiveSendRejection?(error: unknown): boolean;
  /** With a `thread`, the first page has the message that starts it, also when `limit` is 1. */
  read(request: ReadRequest): Promise<ReadPage>;
  /** Like `read`, for replay: only what people wrote, and only messages of the requested conversation. */
  readInbound(request: ReadRequest): Promise<ReadPage>;
  openDirectMessage(user: string, options?: { reportOutboundFailure?: boolean }): Promise<string>;
  /** What our own message at the root of a thread was sent with: its `route`, or the `sendId` of a user notice. Needs `sendReceipts`.
   * Core asks only when it has no record of the message. */
  ownThreadRoute?(conversation: Conversation & { thread: string }): Promise<Required<MessageRoute> | { sendId: string } | undefined>;
  /** Our own message that was sent with this `sendId`. Needs `sendReceipts`. */
  findRelayedMessage?(request: Conversation & { sendId: string; after: string }): Promise<SentMessage | undefined>;
  userDisplayName?(user: string): Promise<string | undefined>;
  permalink(channel: string, ts: string): Promise<string>;
  subscribe(request: Subscription): Promise<void>;
  onInbound(receiver: InboundReceiver): () => void;
  health(): ExternalProviderHealth;
}

/** The failed send certainly did not arrive, so it can be repeated. After any other error it may have arrived. */
export function wasRejected(provider: Pick<ExternalChannelProvider, "isDefinitiveSendRejection">, error: unknown): boolean {
  return error instanceof ReplayRateLimited || error instanceof ExternalThreadUnavailable ||
    provider.isDefinitiveSendRejection?.(error) === true;
}

const CLOCK_SKEW_MS = 60_000;

/** Our own message that was sent with this `sendId`, at `since` or later. Needs `sendReceipts`. */
export async function findSent(
  provider: ExternalChannelProvider, { since, ...request }: Conversation & { sendId: string; since: Date },
): Promise<SentMessage | undefined> {
  if (!provider.findRelayedMessage) throw new Error("Receipt lookup is unavailable");
  return provider.findRelayedMessage({ ...request, after: provider.positionAt(new Date(+since - CLOCK_SKEW_MS)) });
}

export interface ProviderHooks {
  subscribe(request: Subscription): Promise<void>;
  onOutbound(result: NonNullable<ExternalProviderHealth["lastOutbound"]>): Promise<void>;
}

/** What a provider supplies. Add it to `providers/index.ts`. */
export interface ExternalProviderModule {
  readonly id: string;
  readonly displayName: string;
  /** What health notices call the live connection. */
  readonly connectionName: string;
  readonly declaration: ProviderConfigDeclaration;
  commonSettings(values: ConfigValues): CommonSettings;
  /** Changes when the connection must be rebuilt. Core also rebuilds it when the admin user changes. */
  connectionKey(values: ConfigValues): string;
  /** Why the provider cannot run with these settings. A reason keeps it stopped, and is logged. */
  startProblem?(values: ConfigValues): string | undefined;
  create(values: ConfigValues, hooks: ProviderHooks): ExternalChannelProvider;
}

export class ProviderRegistry {
  private readonly providers = new Map<string, ExternalChannelProvider>();

  register(provider: ExternalChannelProvider): void {
    if (this.providers.has(provider.id)) {
      throw new Error(`External provider already registered: ${provider.id}`);
    }
    this.providers.set(provider.id, provider);
  }

  get(id: string): ExternalChannelProvider | undefined {
    return this.providers.get(id);
  }
}
