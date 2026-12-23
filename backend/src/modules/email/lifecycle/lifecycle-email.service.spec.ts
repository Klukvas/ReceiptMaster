import { Logger } from "@nestjs/common";
import type { DataSource } from "typeorm";
import { tenantStore } from "../../../common/tenancy/tenant-context";
import {
  EmailMessageInvalidError,
  EmailPermanentError,
  EmailTransientError,
} from "../email.errors";
import type {
  EmailMessage,
  EmailSendResult,
  EmailSender,
} from "../email.types";
import { SEND_WINDOWS } from "./lifecycle-candidates";
import {
  LIFECYCLE_SCAN_LOCK,
  LifecycleEmailService,
} from "./lifecycle-email.service";
import { LifecycleLinks } from "./lifecycle-links";
import { UnsubscribeTokens } from "./unsubscribe-token";

const SECRET = "test-jwt-secret-that-is-at-least-32-characters";
const ORIGIN = "https://app.example.test";
const USER_A = "0b6c2f8e-7d4a-4f1e-9c3b-5a6d7e8f9a0b";
const USER_B = "1c7d3a9f-8e5b-4a2f-8d4c-6b7e8f9a0b1c";
const TRIAL_END = "2027-01-05T10:00:00.000Z";
const PERIOD_END = "2027-01-20T10:00:00.000Z";

type Row = {
  userId: string;
  email: string;
  emailLocale: string | null;
  endsAt: string;
};
type Call = { sql: string; params: unknown[]; tenant: string | undefined };

const row = (
  userId: string,
  endsAt: string,
  emailLocale: string | null = "uk",
): Row => ({
  userId,
  email: `${userId.slice(0, 8)}@customer.example`,
  emailLocale,
  endsAt,
});

const SENT: EmailSendResult = {
  status: "sent",
  provider: "resend",
  providerMessageId: "re_1",
  failedOver: false,
  attempts: [],
};

/**
 * A DataSource stand-in: answers the lock, the two candidate scans and the claim statements,
 * and records every statement with the tenant context it ran in.
 */
function fakeDatabase(options: {
  locked?: boolean;
  trial?: Row[];
  payment?: Row[];
  alreadyClaimed?: string[];
}) {
  const calls: Call[] = [];
  const claimed = new Set(options.alreadyClaimed ?? []);
  const answer = async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params, tenant: tenantStore.getStore()?.userId });
    if (sql.includes("pg_try_advisory_lock"))
      return [{ locked: options.locked ?? true }];
    if (sql.includes("pg_advisory_unlock"))
      return [{ pg_advisory_unlock: true }];
    if (sql.includes("trial_ends_at")) return options.trial ?? [];
    if (sql.includes("creem_status")) return options.payment ?? [];
    const key = params.join("|");
    if (sql.includes('INSERT INTO "email_deliveries"')) {
      if (claimed.has(key)) return [];
      claimed.add(key);
      return [{ id: `claim-${claimed.size}` }];
    }
    if (sql.includes('DELETE FROM "email_deliveries"')) {
      claimed.delete(key);
      return [[], 1];
    }
    throw new Error(`unexpected SQL: ${sql}`);
  };
  const runner = {
    query: jest.fn(answer),
    release: jest.fn(async () => undefined),
  };
  const dataSource = {
    query: jest.fn(answer),
    createQueryRunner: jest.fn(() => runner),
  } as unknown as DataSource;
  return { dataSource, runner, calls, claimed };
}

function fakeSender(
  enabled: boolean,
  reply: (message: EmailMessage) => Promise<EmailSendResult> = async () => SENT,
) {
  const sent: EmailMessage[] = [];
  const sender: EmailSender = {
    isEnabled: () => enabled,
    providers: () => (enabled ? ["resend"] : []),
    send: jest.fn(async (message: EmailMessage) => {
      sent.push(message);
      return reply(message);
    }),
  };
  return { sender, sent };
}

const links = new LifecycleLinks(
  ORIGIN,
  "/api/v1/",
  new UnsubscribeTokens(SECRET),
);
const serviceWith = (dataSource: DataSource, sender: EmailSender) =>
  new LifecycleEmailService(dataSource, sender, links);

const claimStatements = (calls: Call[]) =>
  calls.filter(({ sql }) => sql.includes("email_deliveries"));

describe("LifecycleEmailService", () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation();
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    jest.spyOn(Logger.prototype, "error").mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it("does nothing, not even open a connection, while email is dormant", async () => {
    const db = fakeDatabase({ trial: [row(USER_A, TRIAL_END)] });
    const { sender } = fakeSender(false);

    expect(await serviceWith(db.dataSource, sender).scan()).toBeNull();

    expect(db.dataSource.createQueryRunner).not.toHaveBeenCalled();
    expect(db.dataSource.query).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("skips the run when another instance holds the scan lock", async () => {
    const db = fakeDatabase({ locked: false, trial: [row(USER_A, TRIAL_END)] });
    const { sender } = fakeSender(true);

    expect(await serviceWith(db.dataSource, sender).scan()).toBeNull();

    expect(db.runner.query).toHaveBeenCalledTimes(1);
    expect(db.runner.query.mock.calls[0][1]).toEqual([LIFECYCLE_SCAN_LOCK]);
    expect(db.dataSource.query).not.toHaveBeenCalled();
    expect(sender.send).not.toHaveBeenCalled();
    expect(db.runner.release).toHaveBeenCalled();
  });

  it("unlocks and releases the lock connection after a run, also when it fails", async () => {
    const db = fakeDatabase({});
    (db.dataSource.query as jest.Mock).mockRejectedValueOnce(
      new Error("db down"),
    );
    const service = serviceWith(db.dataSource, fakeSender(true).sender);

    await expect(service.scan()).rejects.toThrow("db down");
    await expect(service.runScheduledScan()).resolves.toBeUndefined();

    const unlocks = db.runner.query.mock.calls.filter(([sql]) =>
      String(sql).includes("pg_advisory_unlock"),
    );
    expect(unlocks).toHaveLength(2);
    expect(db.runner.release).toHaveBeenCalledTimes(2);
  });

  it("scans each kind inside its window with the trial opt-out, and never in a tenant context", async () => {
    const db = fakeDatabase({});
    await serviceWith(db.dataSource, fakeSender(true).sender).scan();

    const scans = db.calls.filter(({ sql }) =>
      sql.includes('FROM "user_subscriptions"'),
    );
    expect(scans).toHaveLength(2);
    const [trial, payment] = scans;
    expect(trial.params.slice(0, 2)).toEqual([
      SEND_WINDOWS.trial_ending.fromHours,
      SEND_WINDOWS.trial_ending.toHours,
    ]);
    expect(SEND_WINDOWS.trial_ending).toEqual({ fromHours: 48, toHours: 72 });
    expect(trial.sql).toContain('"lifecycle_email_opt_out_at" IS NULL');
    expect(trial.sql).toContain("s.\"plan\" = 'free'");
    expect(trial.sql).toContain('s."creem_subscription_id" IS NULL');
    // Paid during the trial and moved back to Free before its end: never a trial reminder.
    expect(trial.sql).toContain('s."creem_event_at" IS NULL');
    expect(payment.params.slice(0, 2)).toEqual([
      SEND_WINDOWS.payment_failed.fromHours,
      SEND_WINDOWS.payment_failed.toHours,
    ]);
    expect(payment.sql).toContain("s.\"creem_status\" = 'past_due'");
    expect(payment.sql).not.toContain("lifecycle_email_opt_out_at");
    expect(scans.every(({ tenant }) => tenant === undefined)).toBe(true);
  });

  it("claims inside the account's tenant context before sending, keyed by the period only", async () => {
    const db = fakeDatabase({
      trial: [row(USER_A, TRIAL_END)],
      payment: [row(USER_B, PERIOD_END, null)],
    });
    const { sender, sent } = fakeSender(true);

    const summary = await serviceWith(db.dataSource, sender).scan();

    expect(summary?.trial_ending.sent).toBe(1);
    expect(summary?.payment_failed.sent).toBe(1);
    const claims = claimStatements(db.calls);
    expect(claims.map(({ params, tenant }) => [params, tenant])).toEqual([
      [[USER_A, "trial_ending", "2027-01-05"], USER_A],
      [[USER_B, "payment_failed", "2027-01-20"], USER_B],
    ]);
    expect(sent.map(({ idempotencyKey }) => idempotencyKey)).toEqual([
      `trial_ending:${USER_A}:2027-01-05`,
      `payment_failed:${USER_B}:2027-01-20`,
    ]);
  });

  it("puts one-click unsubscribe on the trial email only, and writes in the account's language", async () => {
    const db = fakeDatabase({
      trial: [row(USER_A, TRIAL_END, "ru")],
      payment: [row(USER_B, PERIOD_END, null)],
    });
    const { sender, sent } = fakeSender(true);

    await serviceWith(db.dataSource, sender).scan();

    const [trial, payment] = sent;
    expect(trial.locale).toBe("ru");
    expect(trial.listUnsubscribeUrl).toMatch(
      new RegExp(`^${ORIGIN}/api/v1/email/unsubscribe\\?t=1\\.${USER_A}\\.`),
    );
    expect(trial.text).toContain(`${ORIGIN}/unsubscribe#t=1.${USER_A}.`);
    expect(payment.locale).toBe("en");
    expect(payment).not.toHaveProperty("listUnsubscribeUrl");
    expect(payment.text).not.toContain("unsubscribe");
  });

  it("does not send again for a period already claimed", async () => {
    const db = fakeDatabase({
      trial: [row(USER_A, TRIAL_END)],
      alreadyClaimed: [`${USER_A}|trial_ending|2027-01-05`],
    });
    const { sender } = fakeSender(true);

    const summary = await serviceWith(db.dataSource, sender).scan();

    expect(summary?.trial_ending.already_claimed).toBe(1);
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("gives the claim back after a transient failure, so the next run retries", async () => {
    const db = fakeDatabase({
      trial: [row(USER_A, TRIAL_END), row(USER_B, TRIAL_END)],
    });
    const { sender } = fakeSender(true, async () => {
      throw new EmailTransientError("down", "trial_ending", [], 60000);
    });

    const summary = await serviceWith(db.dataSource, sender).scan();

    expect(summary?.trial_ending.released_after_failure).toBe(2);
    expect(db.claimed.size).toBe(0);
    const deletes = claimStatements(db.calls).filter(({ sql }) =>
      sql.includes("DELETE"),
    );
    expect(deletes.map(({ tenant }) => tenant)).toEqual([USER_A, USER_B]);
  });

  it.each([
    [
      "a provider rejection",
      new EmailPermanentError("bad", "trial_ending", []),
    ],
    ["an unmailable address", new EmailMessageInvalidError("bad address")],
  ])(
    "keeps the claim after %s, so it is never retried",
    async (_name, error) => {
      const db = fakeDatabase({ trial: [row(USER_A, TRIAL_END)] });
      const { sender } = fakeSender(true, async () => {
        throw error;
      });

      const summary = await serviceWith(db.dataSource, sender).scan();

      expect(summary?.trial_ending.kept_after_rejection).toBe(1);
      expect(db.claimed.has(`${USER_A}|trial_ending|2027-01-05`)).toBe(true);
    },
  );

  it("stops a kind and gives the claim back once the daily share is spent", async () => {
    const db = fakeDatabase({
      trial: [row(USER_A, TRIAL_END), row(USER_B, TRIAL_END)],
    });
    const { sender } = fakeSender(true, async () => ({
      status: "skipped",
      reason: "budget",
    }));

    const summary = await serviceWith(db.dataSource, sender).scan();

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(summary?.trial_ending.stopped_budget).toBe(1);
    expect(db.claimed.size).toBe(0);
  });

  it("stops and gives the claim back when email went dormant during the run", async () => {
    const db = fakeDatabase({
      payment: [row(USER_A, PERIOD_END), row(USER_B, PERIOD_END)],
    });
    const { sender } = fakeSender(true, async () => ({ status: "dormant" }));

    const summary = await serviceWith(db.dataSource, sender).scan();

    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(summary?.payment_failed.stopped_dormant).toBe(1);
    expect(db.claimed.size).toBe(0);
  });
});
