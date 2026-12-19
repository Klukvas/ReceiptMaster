import { createHmac } from "crypto";
import { clientIpRateSubject } from "./client-ip-subject";
import type { RateCounter } from "./password-reset-store";
import { normalizedEmailOf } from "./user-email";

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/**
 * Above any of these a reset request is a silent no-op that still answers the same 202.
 * A real user never needs more per address, and every sent link spends the shared provider quota.
 */
export const RESET_RATE_LIMITS = {
  perEmailHourly: { scope: "email:1h", limit: 3, windowSeconds: HOUR_SECONDS },
  perEmailDaily: { scope: "email:24h", limit: 5, windowSeconds: DAY_SECONDS },
  perIpDaily: { scope: "ip:24h", limit: 20, windowSeconds: DAY_SECONDS },
} as const;

export type ResetRateLimitName = keyof typeof RESET_RATE_LIMITS;

/** Versioned, so the derived key can be rotated apart from the JWT secret it comes from. */
const KEY_CONTEXT = "password-reset-rate:v1";

export interface ResetRateCheck extends RateCounter {
  readonly name: ResetRateLimitName;
  readonly limit: number;
}

/**
 * Counter keys are an HMAC under a key derived from a server secret, so neither the address
 * nor the IP can be recovered from Redis by hashing guesses, while the same input always
 * lands on the same counter.
 */
export class ResetRateLimitKeys {
  private readonly key: Buffer;

  constructor(serverSecret: string | undefined) {
    if (typeof serverSecret !== "string" || serverSecret.length === 0)
      throw new Error("JWT_SECRET is required to key password reset limits");
    this.key = createHmac("sha256", serverSecret).update(KEY_CONTEXT).digest();
  }

  forEmail(email: string): string {
    return this.mac(`email\n${normalizedEmailOf(email)}`);
  }

  /** One key per IPv4 address and per IPv6 /64, see clientIpRateSubject. */
  forIp(clientIp: string): string {
    return this.mac(`ip\n${clientIpRateSubject(clientIp)}`);
  }

  /**
   * Every counter one request increments, each with its own window and limit. Without a
   * client IP the per-IP counter is left out, rather than shared by every such request.
   */
  checksFor(email: string, clientIp: string | null): readonly ResetRateCheck[] {
    const emailKey = this.forEmail(email);
    const idFor: Record<ResetRateLimitName, string | null> = {
      perEmailHourly: emailKey,
      perEmailDaily: emailKey,
      perIpDaily: clientIp === null ? null : this.forIp(clientIp),
    };
    return (Object.keys(RESET_RATE_LIMITS) as ResetRateLimitName[]).flatMap(
      (name) => {
        const id = idFor[name];
        if (id === null) return [];
        const { scope, limit, windowSeconds } = RESET_RATE_LIMITS[name];
        return [{ name, limit, windowSeconds, key: `${scope}:${id}` }];
      },
    );
  }

  private mac(value: string): string {
    return createHmac("sha256", this.key).update(value, "utf8").digest("hex");
  }
}
