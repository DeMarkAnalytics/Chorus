export interface Conversation {
  channel: string;
  thread?: string;
}

export interface ExternalMessage extends Conversation {
  ts: string;
  originalAt: Date;
  user?: string;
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

export interface ReadPage {
  messages: ExternalMessage[];
  cursor?: string;
}

export interface SendRequest {
  destination: Conversation | { user: string };
  text: string;
  displayName?: string;
  iconUrl?: string;
  metadata?: { type: string; payload: Record<string, string> };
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
  send(request: SendRequest): Promise<SentMessage>;
  read(request: ReadRequest): Promise<ReadPage>;
  openDirectMessage(user: string): Promise<string>;
  permalink(channel: string, ts: string): Promise<string>;
  subscribe(request: Subscription): Promise<void>;
  onInbound(receiver: InboundReceiver): () => void;
  health(): ExternalProviderHealth;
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
