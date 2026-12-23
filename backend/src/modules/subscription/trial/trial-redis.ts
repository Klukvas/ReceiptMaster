import { Logger, Provider } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";

export const TRIAL_REDIS = Symbol("TRIAL_REDIS");

/** A grant or status read must answer quickly with Redis gone; it never waits for a reconnect. */
const COMMAND_TIMEOUT_MS = 500;
const CONNECT_TIMEOUT_MS = 2000;
const MAX_RECONNECT_DELAY_MS = 5000;

/**
 * Its own fail-fast client, like the password reset one: the shared cache client queues
 * commands while offline, and the trial must instead decide at once (the API refuses,
 * registration grants without the per-IP cap).
 */
export function createTrialRedis(config: ConfigService): Redis {
  const logger = new Logger("TrialRedis");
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
    logger.warn(`trial.redis.error ${error.name}: ${error.message}`);
  });
  redis.on("ready", () => {
    lastError = null;
  });
  return redis;
}

export const trialRedisProvider: Provider = {
  provide: TRIAL_REDIS,
  inject: [ConfigService],
  useFactory: createTrialRedis,
};
