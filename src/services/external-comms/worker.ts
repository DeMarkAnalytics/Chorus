import logger from "@/lib/logger";
import type { InboundHandler, InboundQueue } from "./inbound";
import type { ReadPage, ReadRequest } from "./provider";

const log = logger.child({ module: "external-inbound" });
const REPLAY_RETRY_MS = 15_000;

export class InboundWorker {
  private session = 0;
  private connected = false;
  private targets: ReadRequest[] | undefined;
  private retryAt = 0;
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
    this.retryAt = 0;
    this.adminDiscovered = false;
    this.adminRetryAt = 0;
  }

  async tick(): Promise<void> {
    if (this.running || !this.connected || !this.ownsConnection()) return;
    const session = this.session;
    const current = () => session === this.session && this.ownsConnection();
    this.running = true;
    try {
      if (!this.targets && Date.now() >= this.retryAt) {
        this.retryAt = Date.now() + REPLAY_RETRY_MS;
        const subscriptions = await this.queue.subscriptions(new Date(Date.now() - this.quietWindowMs));
        if (!current()) return;
        this.targets = subscriptions;
        this.retryAt = 0;
      }

      if (this.targets && !this.adminDiscovered && Date.now() >= this.adminRetryAt) {
        this.adminRetryAt = Date.now() + REPLAY_RETRY_MS;
        try {
          this.admin ??= await this.adminConversation();
          if (!current()) return;
          this.targets.unshift(this.admin);
          this.adminDiscovered = true;
          this.retryAt = 0;
        } catch {
          log.warn("External admin DM lookup failed and will retry");
        }
      }

      if (this.targets?.length && Date.now() >= this.retryAt) {
        const unresolved: ReadRequest[] = [];
        for (const target of this.targets) {
          if (!current()) return;
          try {
            await this.queue.backfill(target, this.read, current);
          } catch {
            unresolved.push(target);
            log.warn(target, "External conversation backfill failed and will retry");
          }
        }
        if (!current()) return;
        this.targets = unresolved;
        this.retryAt = Date.now() + REPLAY_RETRY_MS;
      }

      const handler = this.getHandler();
      if (handler && this.targets && current()) {
        await this.queue.drain(handler, this.targets, current);
      }
    } catch {
      log.warn("External inbound worker failed and will retry");
    } finally {
      this.running = false;
    }
  }
}
