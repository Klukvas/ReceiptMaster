import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";
import { TRIAL_REDIS } from "./trial-redis";

export const TRIAL_IP_KEY_PREFIX = "trial:ip:";

/**
 * Takes a slot in one step, so parallel grants from one address cannot all pass a read: the
 * count goes up first, the window starts with the first slot (or heals a key without one),
 * and a count over the limit is put back at once.
 */
const RESERVE_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], ARGV[2]) end
if count > tonumber(ARGV[1]) then
  redis.call('DECR', KEYS[1])
  return 0
end
return 1`;

/** Gives a slot back; never creates a key or leaves one at zero or below. */
const RELEASE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
if redis.call('DECR', KEYS[1]) <= 0 then redis.call('DEL', KEYS[1]) end
return 1`;

/** Fixed-window count of trial slots per client address. Keys must already be opaque. */
export interface TrialIpCounterPort {
  read(key: string): Promise<number>;
  /** True when a slot was taken; false when the address already holds `limit` of them. */
  reserve(key: string, limit: number, windowSeconds: number): Promise<boolean>;
  /** Returns a slot whose grant did not happen. */
  release(key: string): Promise<void>;
}

@Injectable()
export class TrialIpCounter implements TrialIpCounterPort, OnModuleDestroy {
  constructor(@Inject(TRIAL_REDIS) private readonly redis: Redis) {}

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async read(key: string): Promise<number> {
    const value = await this.redis.get(TRIAL_IP_KEY_PREFIX + key);
    const count = Number(value ?? 0);
    return Number.isFinite(count) ? count : 0;
  }

  async reserve(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    const reply = await this.redis.eval(
      RESERVE_SCRIPT,
      1,
      TRIAL_IP_KEY_PREFIX + key,
      limit,
      windowSeconds,
    );
    return Number(reply) === 1;
  }

  async release(key: string): Promise<void> {
    await this.redis.eval(RELEASE_SCRIPT, 1, TRIAL_IP_KEY_PREFIX + key);
  }
}
