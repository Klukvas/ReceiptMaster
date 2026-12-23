import { Inject, Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { resolveEmailLocale } from "../email-locale";
import { emitEmailLog } from "../email-log";
import { EmailMessageInvalidError, EmailPermanentError } from "../email.errors";
import {
  EMAIL_SENDER,
  type EmailMessage,
  type EmailSender,
  type LifecycleEmailKind,
} from "../email.types";
import {
  renderPaymentFailedEmail,
  renderTrialEndingEmail,
} from "../templates/render-email";
import {
  type DeliveryClaim,
  claimDelivery,
  releaseDelivery,
} from "./delivery-claims";
import {
  type LifecycleCandidate,
  findLifecycleCandidates,
  periodKeyOf,
} from "./lifecycle-candidates";
import { LifecycleLinks } from "./lifecycle-links";

/** Session-level lock: one scan at a time across every backend instance. */
export const LIFECYCLE_SCAN_LOCK = "email-lifecycle-scan";

type DeliveryOutcome =
  | "sent"
  | "already_claimed"
  | "kept_after_rejection"
  | "released_after_failure"
  | "stopped_budget"
  | "stopped_dormant";

export type KindSummary = Readonly<Record<DeliveryOutcome, number>>;
export type ScanSummary = Readonly<Record<LifecycleEmailKind, KindSummary>>;

const STOPPING: ReadonlySet<DeliveryOutcome> = new Set([
  "stopped_budget",
  "stopped_dormant",
]);

const emptySummary = (): Record<DeliveryOutcome, number> => ({
  sent: 0,
  already_claimed: 0,
  kept_after_rejection: 0,
  released_after_failure: 0,
  stopped_budget: 0,
  stopped_dormant: 0,
});

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error;

/**
 * Hourly scan for trial-ending and failed-payment emails. Dormant (no provider keys) it returns
 * before touching the database. Each email is claimed in `email_deliveries` before it is sent:
 * a claim is given back when the send may be retried (provider down, budget spent) and kept
 * when a provider refused the message, so a bad address cannot cause a retry every hour.
 */
@Injectable()
export class LifecycleEmailService {
  private readonly logger = new Logger(LifecycleEmailService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
    private readonly links: LifecycleLinks,
  ) {}

  // Half past the hour, away from the billing downgrade that runs on the hour.
  @Cron("30 * * * *")
  async runScheduledScan(): Promise<void> {
    try {
      await this.scan();
    } catch (error) {
      emitEmailLog(this.logger, "error", "email.lifecycle.failed", {
        stage: "scan",
        error: errorName(error),
      });
    }
  }

  /** Null when nothing ran: email is dormant or another instance holds the lock. */
  async scan(): Promise<ScanSummary | null> {
    if (!this.sender.isEnabled()) return null;
    const runner = this.dataSource.createQueryRunner();
    try {
      const [{ locked }] = await runner.query(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS "locked"`,
        [LIFECYCLE_SCAN_LOCK],
      );
      if (!locked) {
        emitEmailLog(this.logger, "log", "email.lifecycle.locked", {});
        return null;
      }
      try {
        return await this.scanAllKinds();
      } finally {
        await runner.query(`SELECT pg_advisory_unlock(hashtext($1))`, [
          LIFECYCLE_SCAN_LOCK,
        ]);
      }
    } finally {
      await runner.release();
    }
  }

  private async scanAllKinds(): Promise<ScanSummary> {
    const trialEnding = await this.scanKind("trial_ending");
    const paymentFailed = await this.scanKind("payment_failed");
    return { trial_ending: trialEnding, payment_failed: paymentFailed };
  }

  private async scanKind(kind: LifecycleEmailKind): Promise<KindSummary> {
    const summary = emptySummary();
    const candidates = await findLifecycleCandidates(this.dataSource, kind);
    for (const candidate of candidates) {
      const outcome = await this.deliver(kind, candidate);
      summary[outcome] += 1;
      if (STOPPING.has(outcome)) break;
    }
    emitEmailLog(this.logger, "log", "email.lifecycle.scan", {
      kind,
      candidates: candidates.length,
      ...summary,
    });
    return summary;
  }

  private async deliver(
    kind: LifecycleEmailKind,
    candidate: LifecycleCandidate,
  ): Promise<DeliveryOutcome> {
    const claim: DeliveryClaim = {
      userId: candidate.userId,
      kind,
      dedupeKey: periodKeyOf(candidate.endsAt),
    };
    if (!(await claimDelivery(this.dataSource, claim)))
      return "already_claimed";
    let status: "sent" | "dormant" | "skipped";
    try {
      status = (await this.sender.send(this.messageFor(claim, candidate)))
        .status;
    } catch (error) {
      return this.afterFailure(claim, error);
    }
    if (status === "sent") return "sent";
    // Nothing went out (keys removed meanwhile, or today's share is spent): try next run.
    await this.release(claim);
    return status === "skipped" ? "stopped_budget" : "stopped_dormant";
  }

  private async afterFailure(
    claim: DeliveryClaim,
    error: unknown,
  ): Promise<DeliveryOutcome> {
    const fields = {
      kind: claim.kind,
      userId: claim.userId,
      error: errorName(error),
    };
    if (
      error instanceof EmailPermanentError ||
      error instanceof EmailMessageInvalidError
    ) {
      emitEmailLog(this.logger, "warn", "email.lifecycle.claim_kept", fields);
      return "kept_after_rejection";
    }
    emitEmailLog(this.logger, "warn", "email.lifecycle.failed", fields);
    await this.release(claim);
    return "released_after_failure";
  }

  /** A failed release leaves the claim in place: that email is not retried, and the log says so. */
  private async release(claim: DeliveryClaim): Promise<void> {
    try {
      await releaseDelivery(this.dataSource, claim);
    } catch (error) {
      emitEmailLog(this.logger, "error", "email.lifecycle.failed", {
        stage: "release",
        kind: claim.kind,
        userId: claim.userId,
        error: errorName(error),
      });
    }
  }

  private messageFor(
    claim: DeliveryClaim,
    candidate: LifecycleCandidate,
  ): EmailMessage {
    const locale = resolveEmailLocale(candidate.emailLocale);
    const base = {
      kind: claim.kind,
      locale,
      to: { email: candidate.email, userId: candidate.userId },
      idempotencyKey: `${claim.kind}:${claim.userId}:${claim.dedupeKey}`,
    };
    if (claim.kind === "payment_failed")
      return {
        ...base,
        ...renderPaymentFailedEmail({
          locale,
          periodEndsAt: candidate.endsAt,
          profileUrl: this.links.profile(),
        }),
      };
    return {
      ...base,
      ...renderTrialEndingEmail({
        locale,
        trialEndsAt: candidate.endsAt,
        profileUrl: this.links.profile(),
        unsubscribeUrl: this.links.unsubscribePage(candidate.userId),
      }),
      listUnsubscribeUrl: this.links.oneClickUnsubscribe(candidate.userId),
    };
  }
}
