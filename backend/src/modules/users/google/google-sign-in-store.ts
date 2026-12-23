import { Inject, Injectable } from "@nestjs/common";
import Redis from "ioredis";
import { z } from "zod";
import { EMAIL_LOCALES } from "../../email/email.types";
import { PASSWORD_RESET_REDIS } from "../password-reset-redis";
import { sha256Hex } from "./google-oauth-client";

/** How long a started sign-in may sit on Google's consent screen. */
export const STATE_TTL_SECONDS = 10 * 60;
/** How long the done page has to redeem the one-time code. */
export const CODE_TTL_SECONDS = 60;

const STATE_KEY_PREFIX = "gsignin:s:";
const CODE_KEY_PREFIX = "gsignin:c:";

const HEX_SHA256 = /^[a-f0-9]{64}$/;

const flowSchema = z.object({
  /** SHA-256 of the binding cookie value of the browser that started the flow. */
  bindingHash: z.string().regex(HEX_SHA256),
  intent: z.enum(["login", "link"]),
  /** The signed-in account for `link`; null for `login`. */
  userId: z.string().uuid().nullable(),
  locale: z.enum(EMAIL_LOCALES).nullable(),
});

const stateSchema = flowSchema.extend({
  codeVerifier: z.string().min(43).max(128),
  nonce: z.string().min(1).max(128),
});

const codeSchema = flowSchema.extend({
  sub: z.string().min(1).max(255),
  email: z.string().min(3).max(254),
  emailVerified: z.boolean(),
});

export type GoogleSignInIntent = z.infer<typeof flowSchema>["intent"];
export type GoogleStateRecord = z.infer<typeof stateSchema>;
export type GoogleCodeRecord = z.infer<typeof codeSchema>;

/** Redis failed or timed out. The message is the client's and never carries a key or value. */
export class GoogleSignInStoreError extends Error {
  constructor(operation: string, cause: unknown) {
    super(
      `${operation} failed: ${cause instanceof Error ? cause.name : "unknown error"}`,
    );
    this.name = new.target.name;
  }
}

/** A stored value that is not a valid record counts as no record: the flow is refused. */
function parse<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (raw === null) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Short-lived Google sign-in state in Redis: the `state` of a flow in progress and the
 * one-time code the done page redeems. Keys are SHA-256 hashes of the values, so a Redis dump
 * holds nothing a browser could replay. Every read is a GETDEL: a value is consumed by its
 * first use, whatever the outcome, so a refused attempt can never be retried.
 *
 * Shares the password reset client: the same fail-fast settings fit (no offline queue,
 * short timeouts), and PasswordResetStore closes it on shutdown.
 */
@Injectable()
export class GoogleSignInStore {
  constructor(@Inject(PASSWORD_RESET_REDIS) private readonly redis: Redis) {}

  saveState(state: string, record: GoogleStateRecord): Promise<void> {
    return this.save(
      STATE_KEY_PREFIX + sha256Hex(state),
      record,
      STATE_TTL_SECONDS,
    );
  }

  async takeState(state: string): Promise<GoogleStateRecord | null> {
    return parse(
      stateSchema,
      await this.take(STATE_KEY_PREFIX + sha256Hex(state)),
    );
  }

  saveCode(code: string, record: GoogleCodeRecord): Promise<void> {
    return this.save(
      CODE_KEY_PREFIX + sha256Hex(code),
      record,
      CODE_TTL_SECONDS,
    );
  }

  async takeCode(code: string): Promise<GoogleCodeRecord | null> {
    return parse(
      codeSchema,
      await this.take(CODE_KEY_PREFIX + sha256Hex(code)),
    );
  }

  private async save(key: string, record: object, ttlSeconds: number) {
    try {
      await this.redis.set(key, JSON.stringify(record), "EX", ttlSeconds);
    } catch (error) {
      throw new GoogleSignInStoreError("save", error);
    }
  }

  private async take(key: string): Promise<string | null> {
    try {
      return await this.redis.getdel(key);
    } catch (error) {
      throw new GoogleSignInStoreError("take", error);
    }
  }
}
