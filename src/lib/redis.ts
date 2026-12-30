// src/lib/redis.ts
// Redis client singleton for Pub/Sub — lazy-initialized, graceful fallback
import Redis, { type RedisOptions } from "ioredis";
import { PRODUCT_NAME } from "@/lib/brand";
import logger from "@/lib/logger";
import { isUsableRedisAddress } from "@/lib/redis-address";
import { redisErrorForLog } from "@/lib/redis-error";

const redisLogger = logger.child({ module: "redis" });

/**
 * Build Redis connection URL from environment variables.
 * Supports two modes:
 * - REDIS_URL: Full URL (local dev, e.g. redis://default:chorus-redis@localhost:6379)
 * - REDIS_HOST + REDIS_PORT + REDIS_USERNAME + REDIS_PASSWORD: Individual vars (CDK deployment)
 */
function getRedisUrl(): string | undefined {
  // Trimmed here, so that the check below and ioredis read the same text.
  const url = process.env.REDIS_URL?.trim();
  if (url) return url;
  const host = process.env.REDIS_HOST?.trim();
  if (!host) return undefined;
  const port = process.env.REDIS_PORT?.trim() || "6379";
  const username = process.env.REDIS_USERNAME?.trim() || "default";
  const password = process.env.REDIS_PASSWORD;
  const protocol = "rediss"; // CDK ElastiCache always uses TLS
  if (password) {
    return `${protocol}://${username}:${encodeURIComponent(password)}@${host}:${port}`;
  }
  return `${protocol}://${host}:${port}`;
}

// globalThis singleton pattern (same as event-bus.ts) to survive Next.js HMR
const globalForRedis = globalThis as unknown as {
  redisPub: Redis | undefined;
  redisSub: Redis | undefined;
  redisGeneral: Redis | undefined;
  /** The address that was refused, so that it is refused and reported once in a process. */
  redisAddressRefused: string | undefined;
};

/**
 * A last test with ioredis itself, for an address that passed isUsableRedisAddress.
 * ioredis reads the address when a client is created, and two things can go wrong:
 * - it throws: a "%" in the sign-in part that starts no escape, or a host name that
 *   cannot be converted. Such an error can carry the whole address, so it is caught
 *   here and never logged.
 * - Node warns about an address the old parser cannot read (DEP0170), and the warning
 *   repeats the address. The check above is there to refuse these first. Should it miss
 *   one, the warning is taken here instead of being printed. Any other warning is passed
 *   on: Node may raise one for a valid address too (DEP0169, about the old parser itself).
 */
function canCreateClient(url: string): boolean {
  const emitWarning = process.emitWarning;
  let warned = false;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const code = typeof rest[0] === "object" ? (rest[0] as { code?: string } | null)?.code : rest[1];
    if (code === "DEP0170" || String(warning).includes(url)) {
      warned = true;
      return;
    }
    (emitWarning as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    new Redis(url, { lazyConnect: true });
  } catch {
    return false;
  } finally {
    process.emitWarning = emitWarning;
  }
  return !warned;
}

/**
 * The address for ioredis, or undefined when there is none or it is not usable.
 * An address that is not usable is reported once, without the address: it holds
 * the password. Chorus then runs without Redis.
 */
function getUsableRedisUrl(): string | undefined {
  const url = getRedisUrl();
  if (url === undefined) return undefined;
  // Refused before, by another copy of this module: Node raises its warning once in a
  // process, so a second trial would not see it.
  if (url === globalForRedis.redisAddressRefused) return undefined;
  if (isUsableRedisAddress(url) && canCreateClient(url)) return url;
  globalForRedis.redisAddressRefused = url;
  redisLogger.error(
    process.env.REDIS_URL?.trim()
      ? `REDIS_URL is not valid, so ${PRODUCT_NAME} runs without Redis. Reserved characters in the user name and the password ` +
        "(such as / ? # @ : % and \\) must be percent-encoded, the host must be a valid host name and the port a number. " +
        "The address is not shown because it holds the password."
      : `The Redis address from REDIS_HOST, REDIS_PORT and REDIS_USERNAME is not valid, so ${PRODUCT_NAME} runs without Redis. ` +
        "REDIS_HOST must be a host name and REDIS_PORT a number, and reserved characters in REDIS_USERNAME " +
        "(such as / ? # @ : % and \\) must be percent-encoded. The address is not shown because it holds the password.",
  );
  return undefined;
}

const REDIS_URL = getUsableRedisUrl();

export function isRedisEnabled(): boolean {
  return !!REDIS_URL;
}

function createClient(name: string, overrides: RedisOptions = {}): Redis {
  const client = new Redis(REDIS_URL!, {
    lazyConnect: true,
    maxRetriesPerRequest: null, // infinite retries for pub/sub
    ...overrides,
    retryStrategy(times) {
      const delay = Math.min(times * 200, 5000);
      redisLogger.warn({ name, delay, attempt: times }, "Reconnecting");
      return delay;
    },
  });
  client.on("error", (err) => {
    // Never the whole error: for a refused sign-in it carries the password.
    redisLogger.error({ name, err: redisErrorForLog(err) }, "Redis error");
  });
  client.on("connect", () => {
    redisLogger.info({ name }, "Connected");
  });
  return client;
}

export function getRedisPublisher(): Redis | null {
  if (!isRedisEnabled()) return null;
  if (!globalForRedis.redisPub) {
    globalForRedis.redisPub = createClient("pub");
  }
  return globalForRedis.redisPub;
}

export function getRedisSubscriber(): Redis | null {
  if (!isRedisEnabled()) return null;
  if (!globalForRedis.redisSub) {
    globalForRedis.redisSub = createClient("sub");
  }
  return globalForRedis.redisSub;
}

export function resetRedisPubSub(): void {
  globalForRedis.redisPub = undefined;
  globalForRedis.redisSub = undefined;
}

/**
 * General-purpose Redis client for request-path use cases (e.g. rate limiting).
 * Uses a separate connection so that pub/sub and rate-limiter traffic don't
 * interfere with each other. Returns null when Redis is not configured.
 *
 * Unlike pub/sub, request-path callers must never block on an unreachable
 * Redis: commands fail fast instead of queueing, and the client connects
 * eagerly so its `status` reflects reachability before the first command.
 * A connection that stays open but stops answering is bounded too: each
 * command rejects after REQUEST_COMMAND_TIMEOUT_MS, and a socket with pending
 * commands and no reply for REQUEST_SOCKET_TIMEOUT_MS is torn down so the
 * client reconnects. A timed-out command stays in ioredis's queue, so resend
 * on reconnect is disabled: otherwise the stalled backlog would be replayed on
 * every recycle and counted again in Redis once it recovers, after the caller
 * was already served by the in-memory fallback.
 */
const REQUEST_COMMAND_TIMEOUT_MS = 500;
const REQUEST_SOCKET_TIMEOUT_MS = 2_000;

export function getRedisGeneral(): Redis | null {
  if (!isRedisEnabled()) return null;
  if (!globalForRedis.redisGeneral) {
    globalForRedis.redisGeneral = createClient("general", {
      lazyConnect: false,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      commandTimeout: REQUEST_COMMAND_TIMEOUT_MS,
      socketTimeout: REQUEST_SOCKET_TIMEOUT_MS,
      autoResendUnfulfilledCommands: false,
    });
  }
  return globalForRedis.redisGeneral;
}
