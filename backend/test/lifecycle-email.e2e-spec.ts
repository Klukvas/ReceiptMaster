import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { randomUUID } from "crypto";
import { EmailTransientError } from "../src/modules/email/email.errors";
import type {
  EmailMessage,
  EmailSendResult,
  EmailSender,
} from "../src/modules/email/email.types";
import {
  LIFECYCLE_SCAN_LOCK,
  LifecycleEmailService,
} from "../src/modules/email/lifecycle/lifecycle-email.service";
import { LifecycleLinks } from "../src/modules/email/lifecycle/lifecycle-links";
import { UnsubscribeTokens } from "../src/modules/email/lifecycle/unsubscribe-token";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import type { RestrictedAppDatabase } from "./helpers/restricted-app-database";

const SECRET = "test-jwt-secret-that-is-at-least-32-characters";
const ORIGIN = "https://app.example.test";

type Fixture = {
  readonly trialEndsInHours?: number;
  readonly periodEndsInHours?: number;
  readonly plan?: "free" | "pro";
  readonly status?: "past_due" | "active";
  readonly creemSubscriptionId?: string;
  /** A Creem event was applied once: the account has paid at some point. */
  readonly paidBefore?: boolean;
  readonly optedOut?: boolean;
  readonly emailLocale?: "uk" | "ru" | "en";
};

/** Records what would have been sent; `failNext` makes the next sends fail transiently. */
class FakeSender implements EmailSender {
  readonly sent: EmailMessage[] = [];
  failNext = 0;

  isEnabled(): boolean {
    return true;
  }

  providers() {
    return ["resend" as const];
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new EmailTransientError("down", message.kind, [], 60000);
    }
    this.sent.push(message);
    return {
      status: "sent",
      provider: "resend",
      providerMessageId: null,
      failedOver: false,
      attempts: [],
    };
  }
}

/**
 * The hourly scan end to end on the migrated schema, run through the restricted runtime role
 * with the production tenant query context: who gets which email, that a period is mailed
 * once, that a transient failure is retried, and that the scan lock is honoured.
 */
describeIsolatedPostgres(
  "lifecycle emails on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let sender: FakeSender;
    let service: LifecycleEmailService;

    beforeAll(async () => {
      // Runs the whole chain, so AddStartTrial1794400000000 provides `trial_ends_at`.
      db = await openMigratedAppDatabase(connection, "befix_lifecycle_email");
    }, 60000);

    afterAll(async () => {
      await db?.close();
    });

    beforeEach(async () => {
      jest.spyOn(Logger.prototype, "log").mockImplementation();
      jest.spyOn(Logger.prototype, "warn").mockImplementation();
      // Every test starts from an empty account list.
      await db.admin.query(`DELETE FROM user_subscriptions`);
      await db.admin.query(`DELETE FROM users`);
      sender = new FakeSender();
      service = new LifecycleEmailService(
        db.app,
        sender,
        new LifecycleLinks(ORIGIN, "api/v1", new UnsubscribeTokens(SECRET)),
      );
    });

    afterEach(() => jest.restoreAllMocks());

    const account = async (fixture: Fixture): Promise<string> => {
      const id = randomUUID();
      await db.admin.query(
        `INSERT INTO users (id, email, password, email_locale, lifecycle_email_opt_out_at)
         VALUES ($1, $2, 'fixture', $3, CASE WHEN $4::boolean THEN now() END)`,
        [
          id,
          `${id}@lifecycle.invalid`,
          fixture.emailLocale ?? null,
          fixture.optedOut ?? false,
        ],
      );
      const hoursFromNow = (hours: number | undefined) =>
        hours === undefined ? null : new Date(Date.now() + hours * 3600_000);
      await db.admin.query(
        `INSERT INTO user_subscriptions
           (user_id, plan, creem_status, creem_subscription_id, current_period_end, trial_ends_at,
            creem_event_at)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7::boolean THEN now() END)`,
        [
          id,
          fixture.plan ?? "free",
          fixture.status ?? null,
          fixture.creemSubscriptionId ?? null,
          hoursFromNow(fixture.periodEndsInHours),
          hoursFromNow(fixture.trialEndsInHours),
          fixture.paidBefore ?? false,
        ],
      );
      return id;
    };

    const deliveries = async () =>
      db.admin.query(
        `SELECT user_id AS "userId", kind, dedupe_key AS "dedupeKey" FROM email_deliveries ORDER BY created_at`,
      );

    const recipients = (kind: string) =>
      sender.sent
        .filter((message) => message.kind === kind)
        .map((message) => message.to.userId)
        .sort();

    it("mails trial accounts 2–3 days before the end, honouring the opt-out", async () => {
      const due = await account({ trialEndsInHours: 60, emailLocale: "uk" });
      await account({ trialEndsInHours: 30 });
      await account({ trialEndsInHours: 80 });
      await account({ trialEndsInHours: 60, optedOut: true });
      await account({
        trialEndsInHours: 60,
        plan: "pro",
        creemSubscriptionId: "sub_1",
      });
      // Paid during the trial, then refunded and moved back to Free before the trial's end.
      await account({ trialEndsInHours: 60, paidBefore: true });

      await service.scan();

      expect(recipients("trial_ending")).toEqual([due]);
      const [message] = sender.sent;
      expect(message.locale).toBe("uk");
      expect(message.listUnsubscribeUrl).toContain(
        `${ORIGIN}/api/v1/email/unsubscribe?t=1.${due}.`,
      );
      const [row] = await deliveries();
      expect(row).toEqual({
        userId: due,
        kind: "trial_ending",
        dedupeKey: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
    });

    it("mails a failed payment inside the window even when reminders are off", async () => {
      const optedOut = await account({
        status: "past_due",
        periodEndsInHours: 24 * 10,
        optedOut: true,
      });
      await account({ status: "past_due", periodEndsInHours: 24 * 40 });
      await account({ status: "active", periodEndsInHours: 24 * 10 });

      await service.scan();

      expect(recipients("payment_failed")).toEqual([optedOut]);
      expect(sender.sent[0]).not.toHaveProperty("listUnsubscribeUrl");
    });

    it("sends each period once across runs", async () => {
      await account({ trialEndsInHours: 60 });
      await account({ status: "past_due", periodEndsInHours: 24 * 10 });

      await service.scan();
      await service.scan();

      expect(sender.sent).toHaveLength(2);
      expect(await deliveries()).toHaveLength(2);
    });

    it("gives the claim back after a transient failure and sends on the next run", async () => {
      const due = await account({ trialEndsInHours: 60 });
      sender.failNext = 1;

      await service.scan();
      expect(sender.sent).toHaveLength(0);
      expect(await deliveries()).toEqual([]);

      await service.scan();
      expect(recipients("trial_ending")).toEqual([due]);
      expect(await deliveries()).toHaveLength(1);
    });

    it("skips the run while another instance holds the scan lock", async () => {
      await account({ trialEndsInHours: 60 });
      const holder = db.admin.createQueryRunner();
      try {
        await holder.query(`SELECT pg_advisory_lock(hashtext($1))`, [
          LIFECYCLE_SCAN_LOCK,
        ]);
        expect(await service.scan()).toBeNull();
        expect(sender.sent).toHaveLength(0);
      } finally {
        await holder.query(`SELECT pg_advisory_unlock(hashtext($1))`, [
          LIFECYCLE_SCAN_LOCK,
        ]);
        await holder.release();
      }

      await service.scan();
      expect(sender.sent).toHaveLength(1);
    });
  },
);
