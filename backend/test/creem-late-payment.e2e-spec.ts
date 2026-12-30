import { CreemService } from "../src/modules/creem/creem.service";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import { RestrictedAppDatabase } from "./helpers/restricted-app-database";
import {
  paid,
  paidAt,
  refund,
  subscription,
  userId,
} from "./helpers/creem-events";

const MINUTE = 60_000;
const DAY = 86_400_000;
const REAL_TIMERS = [
  "hrtime",
  "nextTick",
  "performance",
  "queueMicrotask",
  "setImmediate",
  "clearImmediate",
  "setInterval",
  "clearInterval",
  "setTimeout",
  "clearTimeout",
] as const;
const notify = jest.fn();

describeIsolatedPostgres(
  "Creem late payment retries",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let service: CreemService;
    const rows = () => db.app.getRepository(UserSubscription);
    const stored = () => rows().findOneByOrFail({ user_id: userId });
    const deliver = (eventType: string, object: unknown, createdAt: number) =>
      service.handleWebhookEvent({
        id: `evt_${eventType}_${createdAt}`,
        eventType,
        object,
        created_at: createdAt,
      });

    beforeAll(async () => {
      db = await openMigratedAppDatabase(connection, "creem_late");
      const values = {
        BILLING_ENABLED: true,
        CREEM_PRO_PRODUCT_ID: "prod_pro",
        CREEM_BUSINESS_PRODUCT_ID: "prod_business",
      };
      service = new CreemService(
        { get: (key: string) => values[key] } as never,
        rows(),
        { isConfigured: () => true } as never,
        { notify } as never,
      );
      await db.admin.query(
        "INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')",
        [userId, "test@example.test"],
      );
    });
    beforeEach(async () => {
      notify.mockReset();
      await db.admin.query("DELETE FROM creem_adjustments");
      await db.admin.query("DELETE FROM user_subscriptions");
      await rows().insert({ user_id: userId, plan: "free" });
    });
    afterEach(() => jest.useRealTimers());
    afterAll(async () => {
      await db?.close();
    });

    it("a retried payment sent before the cancellation keeps it ending", async () => {
      const canceledAt = paidAt + 10 * MINUTE;
      await deliver("subscription.paid", paid("tran_old"), paidAt);
      await deliver(
        "subscription.canceled",
        { ...paid("tran_old"), status: "canceled" },
        canceledAt,
      );
      const retry = paid("tran_new", canceledAt - 2 * MINUTE);
      await deliver("subscription.paid", retry, canceledAt - MINUTE);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_status: "canceled",
        creem_subscription_id: subscription.id,
        creem_transaction_id: "tran_new",
        creem_event_at: new Date(canceledAt),
      });

      await service.downgradeCanceledSubscriptions();
      await deliver("subscription.paid", retry, canceledAt - MINUTE);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: null,
        creem_subscription_id: null,
        current_period_end: null,
      });
    });

    it.each([
      ["a refund", "expires with its period"],
      ["the hourly downgrade", "expires with its period"],
      ["a refund", "is renewed"],
      ["the hourly downgrade", "is renewed"],
    ])(
      "a late payment after %s unlinked the row %s",
      async (unlink, ending) => {
        const canceledAt = paidAt + 10 * MINUTE;
        await deliver("subscription.paid", paid(), paidAt);
        await deliver(
          "subscription.canceled",
          { ...paid(), status: "canceled" },
          canceledAt,
        );
        if (unlink === "a refund")
          await deliver("refund.created", refund(), canceledAt + MINUTE);
        else await service.downgradeCanceledSubscriptions();
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_status: null,
          creem_subscription_id: null,
        });

        const periodEnd = new Date(Date.now() + DAY);
        const late = {
          ...paid("tran_new", canceledAt - 2 * MINUTE),
          current_period_end_date: periodEnd.toISOString(),
        };
        await deliver("subscription.paid", late, canceledAt - MINUTE);
        const row = await stored();
        expect(row).toMatchObject({
          plan: "pro",
          creem_status: "canceled",
          creem_subscription_id: subscription.id,
          creem_transaction_id: "tran_new",
          current_period_end: periodEnd,
          creem_event_at: new Date(canceledAt),
        });
        expect(notify.mock.calls).toEqual([
          [{ category: "creem_payment_review", id: row.id }],
        ]);
        // Access lasts while the paid period runs.
        await service.downgradeCanceledSubscriptions();
        expect(await stored()).toMatchObject({ plan: "pro" });

        const renewed = ending === "is renewed";
        if (renewed)
          await deliver(
            "subscription.paid",
            {
              ...paid("tran_next", canceledAt + 20 * MINUTE),
              current_period_end_date: periodEnd.toISOString(),
            },
            canceledAt + 21 * MINUTE,
          );
        jest.useFakeTimers({
          now: periodEnd.getTime() + MINUTE,
          doNotFake: [...REAL_TIMERS],
        });
        await service.downgradeCanceledSubscriptions();
        expect(await stored()).toMatchObject(
          renewed
            ? {
                plan: "pro",
                creem_status: "active",
                creem_subscription_id: subscription.id,
                creem_transaction_id: "tran_next",
              }
            : {
                plan: "free",
                creem_status: null,
                creem_subscription_id: null,
                current_period_end: null,
              },
        );
        expect(notify).toHaveBeenCalledTimes(1);
      },
    );
  },
);
