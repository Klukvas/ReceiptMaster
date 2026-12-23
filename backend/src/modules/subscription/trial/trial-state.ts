import { UserSubscription } from "../entities/user-subscription.entity";
import { isTrialRunning, paidPlanOf } from "../plan-access";

/**
 * The trial as `GET /subscription/status` reports it:
 * - `active`: a free account inside its trial (the effective plan is Start until `endsAt`);
 * - `available`: never trialled and never paid, and a grant would succeed now;
 * - `unavailable`: never trialled and never paid, but trials are switched off or a limit
 *   (the daily cap or this client's IP cap) refuses a grant now;
 * - null: nothing to offer, because the account is on a paid plan, already had its trial,
 *   or has or had a paid subscription.
 */
export type TrialStatus =
  | { status: "active"; endsAt: string }
  | { status: "available" }
  | { status: "unavailable" }
  | null;

export type TrialSource = Pick<
  UserSubscription,
  "plan" | "trial_ends_at" | "creem_subscription_id" | "creem_event_at"
>;

/** Never trialled, never paid, on the free plan. A missing row is a fresh free account. */
export function isTrialEligible(subscription: TrialSource | null): boolean {
  if (!subscription) return true;
  return (
    paidPlanOf(subscription) === "free" &&
    subscription.trial_ends_at === null &&
    subscription.creem_subscription_id === null &&
    subscription.creem_event_at === null
  );
}

/** The running trial of a free account; a paid plan makes the trial irrelevant. */
export function activeTrialOf(
  subscription: TrialSource | null,
  now: Date,
): { status: "active"; endsAt: string } | null {
  if (!subscription?.trial_ends_at) return null;
  if (paidPlanOf(subscription) !== "free") return null;
  if (!isTrialRunning(subscription, now)) return null;
  return { status: "active", endsAt: subscription.trial_ends_at.toISOString() };
}
