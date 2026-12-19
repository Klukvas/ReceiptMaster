import { Logger, Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

export const PASSWORD_RESET_REDIS = Symbol("PASSWORD_RESET_REDIS");

/** A reset request must answer quickly even with Redis gone; it never waits for a reconnect. */
const COMMAND_TIMEOUT_MS = 500;
const CONNECT_TIMEOUT_MS = 2000;
const MAX_RECONNECT_DELAY_MS = 5000;

/**
 * Its own client: the shared cache client queues commands while offline and swallows
 * errors, and a reset must instead fail fast and visibly (request still 202, confirm 503).
 */
export function createPasswordResetRedis(config: ConfigService): Redis {
  const logger = new Logger("PasswordResetRedis");
  const redis = new Redis({
    host: config.get("REDIS_HOST", "localhost"),
    port: config.get("REDIS_PORT", 6379),
    connectTimeout: CONNECT_TIMEOUT_MS,
    commandTimeout: COMMAND_TIMEOUT_MS,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy: (times) => Math.min(times * 200, MAX_RECONNECT_DELAY_MS),
  });
  // A reconnect loop repeats the same error every few seconds: log each new one once.
  let lastError: string | null = null;
  redis.on("error", (error: Error) => {
    if (error.message === lastError) return;
    lastError = error.message;
    logger.warn(`password_reset.redis.error ${error.name}: ${error.message}`);
  });
  redis.on("ready", () => {
    lastError = null;
  });
  return redis;
}

export const passwordResetRedisProvider: Provider = {
  provide: PASSWORD_RESET_REDIS,
  inject: [ConfigService],
  useFactory: createPasswordResetRedis,
};
