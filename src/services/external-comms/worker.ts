import logger from "@/lib/logger";
import type { BackfillProgress, InboundHandler, InboundQueue } from "./inbound";
import { ReplayRateLimited, type ReadPage, type ReadRequest } from "./provider";

const log = logger.child({ module: "external-inbound" });
const REPLAY_RETRY_MS = 15_000;

interface ReplayTarget {
  request: ReadRequest;
  progress?: BackfillProgress;
  retryAt?: number;
}

export class InboundWorker {
  private session = 0;
  private connected = false;
  private targets: ReplayTarget[] | undefined;
  private subscriptionRetryAt = 0;
  private admin?: ReadRequest;
  private adminDiscovered = false;
  private adminRetryAt = 0;
  private running = false;

  constructor(
    private readonly queue: InboundQueue,
    private readonly adminConversation: () => Promise<ReadRequest>,
    private readonly read: (request: ReadRequest) => Promise<ReadPage>,
    private readonly quietWindowMs: number,
    private readonly getHandler: () => InboundHandler | undefined,
    private readonly ownsConnection: () => boolean,
  ) {}

  setConnected(connected: boolean): void {
    this.session++;
    this.connected = connected;
    this.targets = undefined;
    this.subscriptionRetryAt = 0;
    this.adminDiscovered = false;
    this.adminRetryAt = 0;
  }

  async tick(): Promise<void> {
    if (this.running || !this.connected || !this.ownsConnection()) return;
    const session = this.session;
    const current = () => session === this.session && this.ownsConnection();
    this.running = true;
    try {
      if (!this.targets && Date.now() >= this.subscriptionRetryAt) {
        this.subscriptionRetryAt = Date.now() + REPLAY_RETRY_MS;
        const subscriptions = await this.queue.subscriptions(new Date(Date.now() - this.quietWindowMs));
        if (!current()) return;
        this.targets = subscriptions.map(request => ({ request }));
      }
      if (!this.targets) return;

      if (!this.adminDiscovered && Date.now() >= this.adminRetryAt) {
        try {
          this.admin ??= await this.adminConversation();
          if (!current()) return;
          this.targets.unshift({ request: this.admin });
          this.adminDiscovered = true;
        } catch (error) {
          if (!current()) return;
          this.adminRetryAt = error instanceof ReplayRateLimited ? error.retryAt : Date.now() + REPLAY_RETRY_MS;
          log.warn("External admin DM lookup failed and will retry");
        }
      }

      const unresolved: ReplayTarget[] = [];
      for (const target of this.targets) {
        if (!current()) return;
        if (Date.now() < (target.retryAt ?? 0)) {
          unresolved.push(target);
          continue;
        }
        try {
          target.progress ??= { seen: new Set() };
          await this.queue.backfill(target.request, this.read, current, target.progress);
        } catch (error) {
          if (!current()) return;
          if (error instanceof ReplayRateLimited) {
            // Preserve the page cursor and accumulated checkpoint until Slack allows the same request.
            target.retryAt = error.retryAt;
          } else {
            target.retryAt = Date.now() + REPLAY_RETRY_MS;
            target.progress = undefined;
            log.warn(target.request, "External conversation backfill failed and will retry");
          }
          unresolved.push(target);
        }
      }
      if (!current()) return;
      this.targets = unresolved;
      const handler = this.getHandler();
      if (handler) await this.queue.drain(handler, unresolved.map(({ request }) => request), current);
    } catch {
      log.warn("External inbound worker failed and will retry");
    } finally {
      this.running = false;
    }
  }
}
