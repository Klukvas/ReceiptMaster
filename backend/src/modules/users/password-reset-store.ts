import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";
import { z } from "zod";
import { FINGERPRINT_PATTERN } from "./password-reset-token";
import { PASSWORD_RESET_REDIS } from "./password-reset-redis";

export const RESET_TOKEN_TTL_SECONDS = 30 * 60;

const TOKEN_KEY_PREFIX = "pwreset:t:";
export const RATE_KEY_PREFIX = "pwreset:rate:";

const recordSchema = z.object({
  userId: z.string().uuid(),
  fp: z.string().regex(FINGERPRINT_PATTERN),
});

export type PasswordResetRecord = z.infer<typeof recordSchema>;

/** A fixed-window request counter. The key must already be opaque: it is stored as given. */
export interface RateCounter {
  readonly key: string;
  readonly windowSeconds: number;
}

type TransactionReplies = [Error | null, unknown][] | null;

/** Redis failed or timed out. The message is the client's and never carries a key or value. */
export class PasswordResetStoreError extends Error {
  constructor(operation: string, cause: unknown) {
    super(
      `${operation} failed: ${cause instanceof Error ? `${cause.name}: ${cause.message}` : "unknown error"}`,
    );
    this.name = new.target.name;
  }
}

/** The INCR reply of the index-th counter; every counter queued a SET and then an INCR. */
function incrementOf(replies: TransactionReplies, index: number): number {
  const reply = replies?.[index * 2 + 1];
  if (!reply || reply[0])
    throw new PasswordResetStoreError(
      "countRequests",
      reply?.[0] ?? new Error("transaction aborted"),
    );
  return Number(reply[1]);
}

/** A stored value that is not a record is treated as no record: the link is refused. */
function parseRecord(raw: string | null): PasswordResetRecord | null {
  if (raw === null) return null;
  try {
    const parsed = recordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Reset links in Redis, keyed by the SHA-256 of the token. Several links of one account may
 * be live at once; the account fingerprint, not this store, retires them. Every Redis error
 * surfaces as PasswordResetStoreError so callers can decide between "still 202" and "503".
 */
@Injectable()
export class PasswordResetStore implements OnModuleDestroy {
  constructor(@Inject(PASSWORD_RESET_REDIS) private readonly redis: Redis) {}

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async save(tokenHash: string, record: PasswordResetRecord): Promise<void> {
    try {
      await this.redis.set(
        TOKEN_KEY_PREFIX + tokenHash,
        JSON.stringify(record),
        "EX",
        RESET_TOKEN_TTL_SECONDS,
      );
    } catch (error) {
      throw new PasswordResetStoreError("save", error);
    }
  }

  /** Reads and deletes in one command, so of two concurrent confirms only one gets the record. */
  async take(tokenHash: string): Promise<PasswordResetRecord | null> {
    let raw: string | null;
    try {
      raw = await this.redis.getdel(TOKEN_KEY_PREFIX + tokenHash);
    } catch (error) {
      throw new PasswordResetStoreError("take", error);
    }
    return parseRecord(raw);
  }

  /**
   * Counts one request on every counter and returns the counts in the same order. Each window
   * is created and incremented in one MULTI, so a crash between the two can never leave a
   * counter without an expiry, and all counters cost one round trip.
   */
  async countRequests(counters: readonly RateCounter[]): Promise<number[]> {
    let replies: TransactionReplies;
    try {
      const transaction = this.redis.multi();
      for (const { key, windowSeconds } of counters)
        transaction
          .set(RATE_KEY_PREFIX + key, 0, "EX", windowSeconds, "NX")
          .incr(RATE_KEY_PREFIX + key);
      replies = await transaction.exec();
    } catch (error) {
      throw new PasswordResetStoreError("countRequests", error);
    }
    return counters.map((_, index) => incrementOf(replies, index));
  }
}
