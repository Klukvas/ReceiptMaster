import type { EmailKind, EmailProviderName } from "./email.types";

/**
 * Share of a provider's daily cap each kind may use. Registration is unverified, so welcome
 * mail stops at half the cap and can never spend the allowance password resets depend on.
 * Lifecycle reminders come from a scan that could match many accounts at once, so they stop
 * at 30% and a backlog never eats into password resets either.
 */
export const BUDGET_SHARE: Readonly<Record<EmailKind, number>> = {
  password_reset: 1,
  welcome: 0.5,
  trial_ending: 0.3,
  payment_failed: 0.3,
};

const utcDayOf = (now: number): string =>
  new Date(now).toISOString().slice(0, 10);

/** A slot held for one send; given back if the provider does not accept the message. */
export interface BudgetReservation {
  readonly provider: EmailProviderName;
  readonly day: string;
}

/**
 * Sends per provider for the current UTC day, kept in process memory. A slot is reserved
 * before the request (check and count with nothing awaited between), so a burst of concurrent
 * sends cannot all pass the check before any of them is counted.
 */
export class DailyBudget {
  private day = "";
  private readonly used = new Map<EmailProviderName, number>();

  constructor(
    private readonly caps: Readonly<Record<EmailProviderName, number>>,
  ) {}

  usedToday(provider: EmailProviderName, now: number): number {
    this.rollOver(now);
    return this.used.get(provider) ?? 0;
  }

  allows(provider: EmailProviderName, kind: EmailKind, now: number): boolean {
    const limit = Math.floor(this.caps[provider] * BUDGET_SHARE[kind]);
    return this.usedToday(provider, now) < limit;
  }

  /** Null when this kind's share of the cap is spent. */
  tryReserve(
    provider: EmailProviderName,
    kind: EmailKind,
    now: number,
  ): BudgetReservation | null {
    if (!this.allows(provider, kind, now)) return null;
    this.used.set(provider, this.usedToday(provider, now) + 1);
    return { provider, day: this.day };
  }

  /** A slot reserved before UTC midnight belongs to a day already over and is not given back. */
  release({ provider, day }: BudgetReservation): void {
    if (day !== this.day) return;
    this.used.set(provider, Math.max(0, (this.used.get(provider) ?? 0) - 1));
  }

  private rollOver(now: number): void {
    const day = utcDayOf(now);
    if (day === this.day) return;
    this.day = day;
    this.used.clear();
  }
}
