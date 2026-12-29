import logger from "@/lib/logger";
import type { ProviderLifecycle } from "./provider";
import { DEFAULT_WATCHDOG, OUTAGE_NOTICE_MS, type WatchdogThresholds } from "./settings";

const log = logger.child({ module: "external-comms.watchdog" });

export type InboundState = "starting" | "healthy" | "unhealthy";
export type HealthNotice = "unhealthy" | "recovered" | "rebuild_failed";

/** The time without a working connection. Short reconnects in between do not end it. */
export interface Outage {
  readonly since: Date;
  /** The admins were told about it. */
  readonly reported: boolean;
}

interface SocketConnection {
  readonly id?: string;
  connect(lifecycle: ProviderLifecycle): Promise<void>;
  disconnect(): Promise<void>;
}

export class SocketWatchdog {
  private errors: { at: number; sequence: number }[] = [];
  private errorSequence = 0;
  private handledErrors = 0;
  private shortSessions = 0;
  private connectedAt?: number;
  private retryAt = 0;
  private failures = 0;
  private failedRebuilds = 0;
  private operation?: Promise<void>;
  private replace = false;
  private stopped = false;
  private outage?: Outage;
  private droppedAt?: number;
  private rebuildFailed = false;
  private lastRebuildAt?: Date;
  private attempted = false;

  constructor(
    private readonly connection: SocketConnection,
    private readonly setConnected: (connected: boolean) => void,
    private readonly notify: (notice: HealthNotice) => void,
    /** An outage that started under the previous owner of the connection. */
    outage?: Outage,
    // Read on every use, so a hot-reloaded threshold applies from the next event or tick.
    private readonly thresholds: () => WatchdogThresholds = () => DEFAULT_WATCHDOG,
  ) {
    this.outage = outage;
    this.droppedAt = outage && +outage.since;
  }

  snapshot(now = Date.now()) {
    this.errors = this.errors.filter(({ at }) => now - at < this.thresholds().errorWindowMs);
    const state: InboundState = this.outage ? "unhealthy" : this.connectedAt === undefined ? "starting" : "healthy";
    return {
      state,
      connected: this.connectedAt !== undefined,
      errorCount: this.errors.length,
      lastRebuildAt: this.lastRebuildAt,
      outage: this.outage,
    };
  }

  tick(now = Date.now()): Promise<void> | undefined {
    if (this.stopped) return;
    this.settle(now);
    if (this.outage && !this.outage.reported && this.connectedAt === undefined && now - +this.outage.since >= OUTAGE_NOTICE_MS) {
      this.outage = { ...this.outage, reported: true };
      this.notify("unhealthy");
      if (this.rebuildFailed) this.notify("rebuild_failed");
    }
    if (this.operation) return this.operation;
    if ((!this.replace && this.connectedAt !== undefined) || now < this.retryAt) return;

    this.operation = this.rebuild().finally(() => { this.operation = undefined; });
    return this.operation;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.connectedAt = undefined;
    this.setConnected(false);
    await this.connection.disconnect();
  }

  private readonly lifecycle: ProviderLifecycle = {
    connected: () => {
      if (this.stopped || this.replace || this.connectedAt !== undefined) return;
      this.connectedAt = Date.now();
      this.failures = 0;
      this.failedRebuilds = 0;
      if (this.droppedAt !== undefined) {
        log.info({ provider: this.connection.id, downMs: this.connectedAt - this.droppedAt }, "Connection is back");
        this.droppedAt = undefined;
      }
      this.setConnected(true);
    },
    disconnected: () => {
      if (this.stopped || this.replace || this.connectedAt === undefined) return;
      const now = Date.now();
      if (now - this.connectedAt < this.thresholds().shortSessionMs) this.shortSessions++;
      else this.shortSessions = 0;
      this.retryAt = now + this.thresholds().retryMinMs;
      this.markUnhealthy();
      if (this.shortSessions >= this.thresholds().shortSessionLimit) {
        log.warn({ provider: this.connection.id }, "Repeated short sessions triggered a rebuild");
        this.shortSessions = 0;
        this.retryAt = now;
      }
    },
    error: () => {
      if (this.stopped || this.replace) return;
      const now = Date.now();
      this.errors.push({ at: now, sequence: ++this.errorSequence });
      this.snapshot(now);
      if (this.errors.filter(({ sequence }) => sequence > this.handledErrors).length < this.thresholds().errorStormCount) return;
      this.handledErrors = this.errorSequence;
      this.replace = true;
      this.retryAt = now;
      this.markUnhealthy();
      log.warn({ provider: this.connection.id }, "Connection error storm triggered a rebuild");
    },
  };

  /** A connection that has lasted long enough ends the outage. */
  private settle(now: number): void {
    if (this.connectedAt === undefined || now - this.connectedAt < this.thresholds().shortSessionMs) return;
    this.shortSessions = 0;
    if (!this.outage) return;
    const { since, reported } = this.outage;
    log.info({ provider: this.connection.id, outageMs: this.connectedAt - +since, reported }, "Connection recovered");
    if (reported) this.notify("recovered");
    this.outage = undefined;
    this.rebuildFailed = false;
  }

  private markUnhealthy(): void {
    const now = Date.now();
    // It may have lasted long enough since the last tick.
    this.settle(now);
    this.connectedAt = undefined;
    this.setConnected(false);
    this.outage ??= { since: new Date(now), reported: false };
    if (this.droppedAt === undefined) {
      this.droppedAt = now;
      log.warn({ provider: this.connection.id }, "Connection is down");
    }
  }

  private async rebuild(): Promise<void> {
    const rebuilding = this.attempted;
    try {
      if (rebuilding) {
        await this.connection.disconnect();
        if (this.stopped) return;
        this.lastRebuildAt = new Date();
      }
      this.attempted = true;
      this.replace = false;
      await this.connection.connect(this.lifecycle);
    } catch {
      if (this.stopped) return;
      this.markUnhealthy();
      this.failures++;
      if (rebuilding && ++this.failedRebuilds === 3) {
        if (this.outage?.reported) this.notify("rebuild_failed");
        else this.rebuildFailed = true;
      }
      const { retryMinMs, retryMaxMs } = this.thresholds();
      this.retryAt = Date.now() + Math.min(retryMaxMs, retryMinMs * 2 ** (this.failures - 1));
      log.warn({ provider: this.connection.id, failures: this.failures }, "Connection failed and will retry");
    }
  }
}
