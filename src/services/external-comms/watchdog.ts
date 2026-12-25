import logger from "@/lib/logger";
import type { ProviderLifecycle } from "./provider";
import { DEFAULT_WATCHDOG, type WatchdogThresholds } from "./settings";

const log = logger.child({ module: "external-comms.watchdog" });

export type InboundState = "starting" | "healthy" | "unhealthy";
export type HealthNotice = "unhealthy" | "recovered" | "rebuild_failed";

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
  private status: InboundState;
  private lastRebuildAt?: Date;
  private attempted = false;

  constructor(
    private readonly connection: SocketConnection,
    private readonly setConnected: (connected: boolean) => void,
    private readonly notify: (notice: HealthNotice) => void,
    initialHealth: "starting" | "unhealthy" = "starting",
    // Read on every use, so a hot-reloaded threshold applies from the next event or tick.
    private readonly thresholds: () => WatchdogThresholds = () => DEFAULT_WATCHDOG,
  ) {
    this.status = initialHealth;
  }

  snapshot(now = Date.now()) {
    this.errors = this.errors.filter(({ at }) => now - at < this.thresholds().errorWindowMs);
    return {
      state: this.status,
      connected: this.connectedAt !== undefined,
      errorCount: this.errors.length,
      lastRebuildAt: this.lastRebuildAt,
    };
  }

  tick(now = Date.now()): Promise<void> | undefined {
    if (this.stopped) return;
    if (this.connectedAt !== undefined && now - this.connectedAt >= this.thresholds().shortSessionMs && !this.replace) {
      this.shortSessions = 0;
      if (this.status === "unhealthy") this.notify("recovered");
      this.status = "healthy";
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
      if (this.status === "starting") this.status = "healthy";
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

  private markUnhealthy(): void {
    this.connectedAt = undefined;
    this.setConnected(false);
    if (this.status !== "unhealthy") {
      this.status = "unhealthy";
      this.notify("unhealthy");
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
      if (rebuilding && ++this.failedRebuilds === 3) this.notify("rebuild_failed");
      const { retryMinMs, retryMaxMs } = this.thresholds();
      this.retryAt = Date.now() + Math.min(retryMaxMs, retryMinMs * 2 ** (this.failures - 1));
      log.warn({ provider: this.connection.id, failures: this.failures }, "Connection failed and will retry");
    }
  }
}
