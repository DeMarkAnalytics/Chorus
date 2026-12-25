import type { ProviderConfigDeclaration } from "./config/schema";
import type { CommonSettings, ConfigValues } from "./settings";

export interface Conversation {
  channel: string;
  thread?: string;
}

export interface ExternalMessage extends Conversation {
  ts: string;
  originalAt: Date;
  user?: string;
  directMessage?: boolean;
  text: string;
  raw: Record<string, unknown>;
}

export interface ReadRequest extends Conversation {
  after?: string;
  cursor?: string;
  limit?: number;
}

export class ReplayRateLimited extends Error {
  constructor(readonly retryAt: number) {
    super("External provider rate-limited replay");
  }
}

export class ExternalThreadUnavailable extends Error {
  constructor(readonly channel: string, readonly thread: string) {
    super("External message thread is unavailable");
  }
}

export interface ReadPage {
  messages: ExternalMessage[];
  cursor?: string;
}

export interface SendRequest {
  destination: Conversation | { user: string };
  text: string;
  displayName?: string;
  iconUrl?: string;
  /** Slack emoji code such as ":owl:", used when there is no image URL. */
  iconEmoji?: string;
  metadata?: { type: string; payload: Record<string, string> };
  /** Marks the message as this user notice, for `ownThreadRoute` and `findRelayedMessage`. Replaces `metadata`. */
  noticeUuid?: string;
}

export interface SentMessage {
  channel: string;
  ts: string;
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

export interface ProviderLifecycle {
  connected(): void;
  disconnected(): void;
  error(error: unknown): void;
}

export interface ExternalChannelProvider {
  readonly id: string;
  connect(lifecycle: ProviderLifecycle): Promise<void>;
  disconnect(): Promise<void>;
  /** Takes new credentials. Sends and reads use them at once, the live connection from the next `connect()`. */
  configure(values: ConfigValues): void;
  send(request: SendRequest): Promise<SentMessage>;
  isDefinitiveSendRejection?(error: unknown): boolean;
  read(request: ReadRequest): Promise<ReadPage>;
  /** Like `read`, for replay: only what people wrote, and only messages of the requested conversation. */
  readInbound(request: ReadRequest): Promise<ReadPage>;
  openDirectMessage(user: string, options?: { reportOutboundFailure?: boolean }): Promise<string>;
  /** What our own message at the root of a thread was about: an agent's item, or a user notice. */
  ownThreadRoute?(conversation: Conversation & { thread: string }): Promise<{
    agentUuid: string;
    entityType: string;
    entityUuid: string;
  } | { noticeUuid: string } | undefined>;
  findRelayedMessage?(request: Conversation & { relayUuid: string; after: string }): Promise<SentMessage | undefined>;
  userDisplayName?(user: string): Promise<string | undefined>;
  permalink(channel: string, ts: string): Promise<string>;
  subscribe(request: Subscription): Promise<void>;
  onInbound(receiver: InboundReceiver): () => void;
  health(): ExternalProviderHealth;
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
