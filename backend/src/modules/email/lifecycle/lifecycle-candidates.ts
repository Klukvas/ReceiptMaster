import type { DataSource } from "typeorm";
import type { LifecycleEmailKind } from "../email.types";

const HOUR = 1;
const DAY = 24 * HOUR;

/**
 * When each email may go out, in hours relative to now. The scan runs hourly, so a 24-hour
 * window reaches every account once; a window also stops a backlog (keys arriving after the
 * product has run dormant for weeks) from mailing states that are long over.
 *
 * - trial_ending: the trial ends 2 to 3 days from now.
 * - payment_failed: the paid period ends between 3 days ago and 31 days from now. An unpaid
 *   subscription is moved to Free hourly once its period end has passed, so in practice the
 *   lower bound only matters while billing is switched off; the upper bound covers a provider
 *   that has already moved the period end on to the next monthly renewal.
 */
export const SEND_WINDOWS: Readonly<
  Record<
    LifecycleEmailKind,
    { readonly fromHours: number; readonly toHours: number }
  >
> = {
  trial_ending: { fromHours: 2 * DAY, toHours: 3 * DAY },
  payment_failed: { fromHours: -3 * DAY, toHours: 31 * DAY },
};

/** Accounts handled per kind per run; the daily budget stops sending well before this. */
export const SCAN_BATCH_LIMIT = 500;

export interface LifecycleCandidate {
  readonly userId: string;
  readonly email: string;
  /** users.email_locale; null falls back to the mailer default. */
  readonly emailLocale: string | null;
  /** The trial end or the paid period end the email is about. */
  readonly endsAt: Date;
}

/**
 * `users` and `user_subscriptions` carry no row security, so the scan reads them outside any
 * tenant context. Deliveries already made are not filtered here: `email_deliveries` is FORCE
 * RLS, and the per-account claim decides that.
 *
 * trial_ending matches the running-trial rule of `effectivePlanOf`: stored plan free and the
 * own trial not yet over. A payment keeps a future `trial_ends_at` (it is only filled when
 * empty), and the hourly downgrade clears the Creem ids but keeps `creem_event_at`; so
 * `creem_event_at IS NULL`, the "never paid" marker the trial grant also uses, keeps out an
 * account that paid during its trial and was moved back to Free before that date.
 */
const CANDIDATE_SQL: Readonly<Record<LifecycleEmailKind, string>> = {
  trial_ending: `
    SELECT u."id" AS "userId", u."email", u."email_locale" AS "emailLocale",
           s."trial_ends_at" AS "endsAt"
      FROM "user_subscriptions" s
      JOIN "users" u ON u."id" = s."user_id"
     WHERE s."trial_ends_at" >= now() + ($1 * interval '1 hour')
       AND s."trial_ends_at" <  now() + ($2 * interval '1 hour')
       AND s."plan" = 'free'
       AND s."creem_subscription_id" IS NULL
       AND s."creem_event_at" IS NULL
       AND u."isActive"
       AND u."lifecycle_email_opt_out_at" IS NULL
     ORDER BY s."trial_ends_at", u."id"
     LIMIT $3`,
  // Sent whatever the opt-out says: the account is about to lose what it pays for.
  payment_failed: `
    SELECT u."id" AS "userId", u."email", u."email_locale" AS "emailLocale",
           s."current_period_end" AS "endsAt"
      FROM "user_subscriptions" s
      JOIN "users" u ON u."id" = s."user_id"
     WHERE s."creem_status" = 'past_due'
       AND s."current_period_end" >= now() + ($1 * interval '1 hour')
       AND s."current_period_end" <  now() + ($2 * interval '1 hour')
       AND u."isActive"
     ORDER BY s."current_period_end", u."id"
     LIMIT $3`,
};

export async function findLifecycleCandidates(
  dataSource: DataSource,
  kind: LifecycleEmailKind,
): Promise<LifecycleCandidate[]> {
  const { fromHours, toHours } = SEND_WINDOWS[kind];
  const rows: LifecycleCandidate[] = await dataSource.query(
    CANDIDATE_SQL[kind],
    [fromHours, toHours, SCAN_BATCH_LIMIT],
  );
  return rows.map((row) => ({ ...row, endsAt: new Date(row.endsAt) }));
}

/**
 * The period one email is about, as a UTC date ("2027-01-05"). Only this goes into
 * `email_deliveries.dedupe_key`: one trial end or one unpaid period gets one email.
 */
export function periodKeyOf(endsAt: Date): string {
  return endsAt.toISOString().slice(0, 10);
}
