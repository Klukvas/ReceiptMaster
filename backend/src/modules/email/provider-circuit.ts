import type { EmailProviderName } from "./email.types";
import type { ProviderFailureClass } from "./providers/email-provider";

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const TRANSIENT_COOLDOWN_MS = MINUTE_MS;
export const MAX_RETRY_AFTER_COOLDOWN_MS = 15 * MINUTE_MS;
export const AUTH_COOLDOWN_MS = 15 * MINUTE_MS;
export const MAX_QUOTA_COOLDOWN_MS = 6 * HOUR_MS;

/** What made the last attempt fail; a timeout or lost connection counts as "ambiguous". */
export type CircuitFailure = ProviderFailureClass | "ambiguous";

export function msUntilNextUtcMidnight(now: number): number {
  return DAY_MS - (now % DAY_MS);
}

export function cooldownFor(
  failure: CircuitFailure,
  retryAfterMs: number | null,
  now: number,
): number {
  if (failure === "auth") return AUTH_COOLDOWN_MS;
  // Free-tier quotas reset at UTC midnight; the cap keeps a misread quota from silencing a provider all day.
  if (failure === "quota")
    return Math.min(msUntilNextUtcMidnight(now), MAX_QUOTA_COOLDOWN_MS);
  const requested = Math.max(TRANSIENT_COOLDOWN_MS, retryAfterMs ?? 0);
  return Math.min(requested, MAX_RETRY_AFTER_COOLDOWN_MS);
}

interface OpenCircuit {
  readonly until: number;
  readonly openedAt: number;
}

/** Per-provider "skip until" timestamps, kept in process memory. */
export class ProviderCircuit {
  private readonly circuits = new Map<EmailProviderName, OpenCircuit>();

  isSkipped(provider: EmailProviderName, now: number): boolean {
    return (this.circuits.get(provider)?.until ?? 0) > now;
  }

  /** Never shortens a cooldown that is already longer. Returns when the provider is tried again. */
  open(provider: EmailProviderName, cooldownMs: number, now: number): number {
    const until = Math.max(now + cooldownMs, this.reopensAt(provider) ?? 0);
    this.circuits.set(provider, { until, openedAt: now });
    return until;
  }

  /**
   * Clears the cooldown after a success, unless that attempt started before the circuit last
   * opened: a slow success from earlier says nothing about the failure seen since.
   * Returns whether a cooldown was cleared.
   */
  close(provider: EmailProviderName, attemptStartedAt: number): boolean {
    const circuit = this.circuits.get(provider);
    if (!circuit || attemptStartedAt <= circuit.openedAt) return false;
    return this.circuits.delete(provider);
  }

  reopensAt(provider: EmailProviderName): number | null {
    return this.circuits.get(provider)?.until ?? null;
  }
}
