import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ThrottlerGuard } from "@nestjs/throttler";
import { createHmac, randomUUID } from "crypto";
import * as request from "supertest";
import { GlobalExceptionFilter } from "../src/common/filters/GlobalExceptionFilter";
import { CreemController } from "../src/modules/creem/creem.controller";
import { CreemService } from "../src/modules/creem/creem.service";
import { runDisputeLost } from "../src/modules/creem/creem-dispute-lost.cli";
import { Product } from "../src/modules/products/entities/product.entity";
import { Order } from "../src/modules/orders/entities/order.entity";
import { SubscriptionService } from "../src/modules/subscription/subscription.service";
import { PLAN_LIMITS } from "../src/modules/subscription/config/plans.config";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import { RestrictedAppDatabase } from "./helpers/restricted-app-database";
import {
  activePeriod,
  checkout,
  deliveryOrders,
  dispute,
  paid,
  paidAt,
  paidPeriod,
  refund,
  refundedPeriod,
  subscription,
  undated,
  userId,
} from "./helpers/creem-events";

const secret = "test-signature-key";
const trialEnd = new Date("2030-01-01");
const notify = jest.fn();

async function createApp(db: RestrictedAppDatabase) {
  const values = {
    BILLING_ENABLED: true,
    CREEM_WEBHOOK_SECRET: secret,
    CREEM_PRO_PRODUCT_ID: "prod_pro",
    CREEM_BUSINESS_PRODUCT_ID: "prod_business",
  };
  const service = new CreemService(
    { get: (key: string) => values[key] } as never,
    db.app.getRepository(UserSubscription),
    { isConfigured: () => true } as never,
    { notify } as never,
  );
  const module = await Test.createTestingModule({
    controllers: [CreemController],
    providers: [{ provide: CreemService, useValue: service }],
  })
    .overrideGuard(ThrottlerGuard)
    .useValue({ canActivate: () => true })
    .compile();
  const app = module.createNestApplication({ rawBody: true });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.listen(0, "127.0.0.1");
  return app;
}

describeIsolatedPostgres(
  "Creem signed adjustment webhooks",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let app: INestApplication;
    const rows = () => db.app.getRepository(UserSubscription);
    const stored = () => rows().findOneByOrFail({ user_id: userId });
    const adjustments = () => db.app.query("SELECT * FROM creem_adjustments");

    beforeAll(async () => {
      db = await openMigratedAppDatabase(connection, "creem");
      app = await createApp(db);
      await db.admin.query(
        "INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')",
        [userId, "test@example.test"],
      );
    });
    afterAll(async () => {
      await app?.close();
      await db?.close();
    });

    beforeEach(async () => {
      notify.mockReset();
      await db.admin.query("DELETE FROM creem_adjustments");
      await db.admin.query("DELETE FROM user_subscriptions");
      await rows().insert({
        user_id: userId,
        plan: "free",
        trial_ends_at: trialEnd,
      });
    });

    function post(
      eventType: string,
      object: unknown,
      id = "evt_" + randomUUID(),
      valid = true,
      createdAt = Date.now(),
    ) {
      const body = JSON.stringify(
        { id, eventType, object, created_at: createdAt },
        null,
        2,
      );
      const signature = createHmac("sha256", secret).update(body).digest("hex");
      return request(app.getHttpServer())
        .post("/creem/webhook")
        .set("Content-Type", "application/json")
        .set("creem-signature", valid ? signature : "bad")
        .send(body);
    }

    it("revokes a current checkout immediately and preserves the own trial", async () => {
      await post("checkout.completed", checkout).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: "tran_first",
      });
      await post("refund.created", refund()).expect(200, { ok: true });
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_status: null,
        current_period_end: null,
        creem_subscription_id: null,
        creem_customer_id: null,
        creem_transaction_id: "tran_first",
        trial_ends_at: trialEnd,
      });
      expect(notify).not.toHaveBeenCalled();
    });

    it("counts distinct partials once across retries and fresh-id resends", async () => {
      await post("subscription.paid", paid()).expect(200);
      const first = refund("ref_partial", 700);
      for (const id of ["evt_original", "evt_original", "evt_resend"]) {
        await post("refund.created", first, id).expect(200);
      }
      expect(await adjustments()).toHaveLength(1);
      expect((await stored()).plan).toBe("pro");
      expect(notify).not.toHaveBeenCalled();
      await post("refund.created", refund("ref_more", 510)).expect(200);
      expect((await stored()).plan).toBe("free");
      expect(await adjustments()).toHaveLength(2);
    });

    it("keeps incomparable refunds out of the total and requests review", async () => {
      await post("subscription.paid", paid()).expect(200);
      const unknown = refund("ref_unknown");
      await post("refund.created", {
        ...unknown,
        transaction: {
          ...unknown.transaction,
          amount: null,
          amount_paid: null,
        },
      }).expect(200);
      await post("refund.created", {
        ...refund(),
        refund_currency: "USD",
      }).expect(200);
      await post("refund.created", refund("ref_valid", 10)).expect(200);
      expect(notify.mock.calls.map(([alert]) => alert.category)).toEqual([
        "creem_refund_review",
        "creem_refund_review",
      ]);
      expect((await stored()).plan).toBe("pro");
      expect(await adjustments()).toHaveLength(3);
    });

    it("honors a cumulative full refund after a missed partial and blocks retries", async () => {
      await post("subscription.paid", paid()).expect(200);
      const last = refund("ref_last", 5);
      await post("refund.created", {
        ...last,
        transaction: { ...last.transaction, refunded_amount: 1210 },
      }).expect(200);
      await post("subscription.paid", paid()).expect(200);
      expect((await stored()).plan).toBe("free");
    });

    it("serializes payment and reversal even when neither has a local link yet", async () => {
      await Promise.all([
        post("subscription.paid", paid()).expect(200),
        post("refund.created", refund()).expect(200),
      ]);
      expect((await stored()).plan).toBe("free");
      expect(await adjustments()).toHaveLength(1);
    });

    it("clears retained billing links when cancellation is confirmed", async () => {
      await post("subscription.paid", paid()).expect(200);
      await post("refund.created", refund("ref_open", 1210, "active")).expect(
        200,
      );
      await post("subscription.canceled", {
        ...paid(),
        status: "canceled",
      }).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_subscription_id: null,
        creem_customer_id: null,
        creem_transaction_id: "tran_first",
        creem_paid_at: new Date(paidAt),
      });
    });

    it("serializes simultaneous partials against the same payment", async () => {
      await post("subscription.paid", paid()).expect(200);
      await Promise.all(
        ["ref_a", "ref_b"].map((id) =>
          post("refund.created", refund(id, 605)).expect(200),
        ),
      );
      expect((await stored()).plan).toBe("free");
    });

    it("blocks an early reversal on checkout, paid, active, trialing and update", async () => {
      await post("refund.created", refund()).expect(200);
      await post("checkout.completed", checkout).expect(200);
      await post("subscription.paid", paid()).expect(200);
      await post("subscription.active", subscription).expect(200);
      await post("subscription.trialing", {
        ...subscription,
        status: "trialing",
      }).expect(200);
      await post("subscription.update", subscription).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_subscription_id: null,
        creem_customer_id: null,
        creem_status: null,
      });
      await post("subscription.paid", paid("tran_next", paidAt + 10000)).expect(
        200,
      );
      expect((await stored()).plan).toBe("pro");
    });

    it.each([
      ["checkout.completed", checkout],
      ["subscription.paid", paid()],
    ] as const)(
      "links billing without granting when a live refund precedes %s",
      async (type, payload) => {
        await post("refund.created", refund("ref_live", 1210, "active")).expect(
          200,
        );
        await post(type, payload).expect(200);
        expect(await stored()).toMatchObject({
          plan: "free",
          current_period_end: null,
          creem_subscription_id: subscription.id,
          creem_customer_id: subscription.customer,
          creem_status: "active",
          creem_transaction_id: "tran_first",
          creem_paid_at: new Date(paidAt),
          trial_ends_at: trialEnd,
        });
        await expect(
          app
            .get(CreemService)
            .createCheckout(userId, "test@example.test", "pro"),
        ).rejects.toMatchObject({ errorCode: "SUBSCRIPTION_ALREADY_EXISTS" });
        await post("subscription.canceled", {
          ...paid(),
          status: "canceled",
        }).expect(200);
        await post(type, payload).expect(200);
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_status: null,
          creem_subscription_id: null,
          creem_customer_id: null,
        });
      },
    );

    it("returns a cancellable billing status with only free limits after a live refund", async () => {
      await rows().update({ user_id: userId }, { trial_ends_at: new Date(0) });
      await post("subscription.paid", paid()).expect(200);
      await post("refund.created", refund("ref_live", 1210, "active")).expect(
        200,
      );
      const subscriptions = new SubscriptionService(
        rows(),
        db.app.getRepository(Product),
        db.app.getRepository(Order),
        db.app,
      );
      expect(await subscriptions.getStatus(userId)).toMatchObject({
        plan: "free",
        paidPlan: "free",
        trial: null,
        limits: PLAN_LIMITS.free,
        billingStatus: "active",
        hasBillingSubscription: true,
        currentPeriodEnd: null,
      });
    });

    it("keeps an uncanceled link, follows its status without access and grants a new payment", async () => {
      await post("subscription.paid", paid()).expect(200);
      await post("refund.created", refund("ref_live", 1210, "active")).expect(
        200,
      );
      await post("subscription.active", subscription).expect(200);
      await post("subscription.update", subscription).expect(200);
      await post("subscription.past_due", subscription).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_subscription_id: subscription.id,
        creem_customer_id: "cust_one",
        creem_status: "past_due",
        current_period_end: null,
      });
      expect(notify.mock.calls).toEqual([
        [{ category: "creem_cancel_billing", id: (await adjustments())[0].id }],
      ]);
      await post("subscription.paid", paid("tran_new", paidAt + 1234)).expect(
        200,
      );
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: "tran_new",
      });
    });

    it("does not apply a previous subscription's refund to a new activation", async () => {
      await post("subscription.paid", paid()).expect(200);
      await post("subscription.canceled", {
        ...paid(),
        status: "canceled",
      }).expect(200);
      await post("subscription.active", {
        ...subscription,
        id: "sub_second",
      }).expect(200);
      await post("refund.created", refund()).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_subscription_id: "sub_second",
        creem_transaction_id: null,
      });
    });

    it("keeps the paid timestamp after the checkout is redelivered", async () => {
      await post("checkout.completed", checkout).expect(200);
      await post("subscription.paid", paid()).expect(200);
      await post("checkout.completed", checkout).expect(200);
      expect((await stored()).creem_paid_at).toEqual(new Date(paidAt));
    });

    it("uses the order date on checkout and refuses an undated checkout resend after reversal", async () => {
      await post("checkout.completed", checkout).expect(200);
      expect((await stored()).creem_paid_at).toEqual(
        new Date(checkout.order.created_at),
      );
      await post("refund.created", refund()).expect(200);
      await post("checkout.completed", {
        ...checkout,
        order: { ...checkout.order, transaction: "tran_old", created_at: null },
      }).expect(200);
      const row = await stored();
      expect(row).toMatchObject({
        plan: "free",
        creem_transaction_id: "tran_first",
        creem_paid_at: new Date(paidAt),
      });
      expect(notify.mock.calls).toEqual([
        [{ category: "creem_payment_review", id: row.id }],
      ]);
    });

    it("never grants an undated resend over a full reversal", async () => {
      await post("subscription.paid", paid()).expect(200);
      await post("refund.created", refund()).expect(200);
      await post("subscription.paid", undated("tran_old"), "evt_resend").expect(
        200,
      );
      const row = await stored();
      expect(row).toMatchObject({
        plan: "free",
        creem_transaction_id: "tran_first",
        creem_paid_at: new Date(paidAt),
        creem_subscription_id: null,
        creem_customer_id: null,
      });
      expect(notify.mock.calls).toEqual([
        [{ category: "creem_payment_review", id: row.id }],
      ]);
    });

    it("blocks an undated payment before a reversed pointer can be linked", async () => {
      await post("refund.created", refund()).expect(200);
      await post("subscription.paid", undated("tran_unknown")).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_transaction_id: null,
      });
      expect(notify).toHaveBeenCalledWith({
        category: "creem_payment_review",
        id: (await stored()).id,
      });
      await post("subscription.paid", paid("tran_old", paidAt - 1)).expect(200);
      expect((await stored()).plan).toBe("free");
    });

    it.each([paid(), undated()])(
      "orders a genuine payment ahead of a fresh resend of A %#",
      async (first) => {
        await post(
          "subscription.paid",
          first,
          "evt_manual",
          true,
          paidAt + 90000,
        ).expect(200);
        expect((await stored()).creem_paid_at).toEqual(
          first.last_transaction.created_at ? new Date(paidAt) : null,
        );
        await post(
          "subscription.paid",
          paid("tran_new", paidAt + 10000),
          "evt_b",
          true,
          paidAt + 20000,
        ).expect(200);
        await post("refund.created", refund()).expect(200);
        expect(await stored()).toMatchObject({
          plan: "pro",
          creem_transaction_id: "tran_new",
          creem_paid_at: new Date(paidAt + 10000),
        });
      },
    );

    const previous = {
      ...paid("tran_previous", Date.parse("2024-09-12T11:58:38.000Z")),
      current_period_end_date: "2024-10-12T11:58:38.000Z",
    };
    const previousRefund = {
      ...refund("ref_previous"),
      transaction: {
        ...refund().transaction,
        id: previous.last_transaction.id,
        created_at: previous.last_transaction.created_at,
      },
    };

    it.each(["refund", "lost dispute"])(
      "revokes Pro after cancellation without a payment pointer via %s",
      async (kind) => {
        await post("subscription.active", subscription).expect(200);
        await post("subscription.canceled", {
          ...subscription,
          status: "canceled",
        }).expect(200);
        expect(await stored()).toMatchObject({
          plan: "pro",
          creem_status: "canceled",
          creem_transaction_id: null,
          creem_paid_at: null,
        });
        if (kind === "refund") {
          await post("refund.created", refund()).expect(200);
        } else {
          await post("dispute.created", dispute).expect(200);
          expect(await runDisputeLost([dispute.id], db.app)).toBe(true);
        }
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_subscription_id: null,
          creem_transaction_id: checkout.order.transaction,
          current_period_end: null,
        });
      },
    );

    it.each([
      [paidAt + 1000, "pro"],
      [paidAt + 1001, "free"],
    ] as const)(
      "uses the recorded transaction period end %i when resolving a loss",
      async (end, plan) => {
        await post("subscription.active", activePeriod).expect(200);
        await post("dispute.created", {
          ...dispute,
          transaction: {
            ...dispute.transaction,
            created_at: previous.last_transaction.created_at,
            period_start: previous.last_transaction.created_at,
            period_end: end,
          },
        }).expect(200);
        expect(await runDisputeLost([dispute.id], db.app)).toBe(true);
        expect((await stored()).plan).toBe(plan);
      },
    );

    it("links and reverses a payment created one second before its period", async () => {
      await post("subscription.active", activePeriod).expect(200);
      await post("subscription.paid", paidPeriod).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: checkout.order.transaction,
        creem_paid_at: new Date(paidAt),
      });
      await post("refund.created", refundedPeriod).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        current_period_end: null,
      });
    });

    it("only records an older refund on a legacy subscription", async () => {
      await post("subscription.active", {
        ...subscription,
        current_period_end_date: "2024-12-12T11:58:38.000Z",
      }).expect(200);
      const before = await stored();
      expect(before).toMatchObject({
        plan: "pro",
        creem_transaction_id: null,
        creem_paid_at: null,
      });
      await post("refund.created", {
        ...refundedPeriod,
        subscription,
      }).expect(200);
      expect(await adjustments()).toHaveLength(1);
      expect(await stored()).toEqual(before);
      expect(notify).not.toHaveBeenCalled();
    });

    it.each(deliveryOrders)(
      "ends without paid access from $seed after $order",
      async ({ seed, events }) => {
        if (seed === "expired A") {
          await post(
            "subscription.paid",
            previous,
            "evt_a",
            true,
            paidAt - 3000,
          ).expect(200);
          await post(
            "subscription.canceled",
            {
              ...previous,
              status: "canceled",
            },
            "evt_cancel_a",
            true,
            paidAt - 2000,
          ).expect(200);
          await app.get(CreemService).downgradeCanceledSubscriptions();
          expect(await stored()).toMatchObject({
            plan: "free",
            creem_transaction_id: previous.last_transaction.id,
            creem_subscription_id: null,
          });
        }
        for (const [type, payload, time] of events) {
          await post(type, payload, undefined, true, time).expect(200);
        }
        expect(await stored()).toMatchObject({
          plan: "free",
          current_period_end: null,
          creem_transaction_id: checkout.order.transaction,
        });
      },
    );

    it("keeps a partially refunded renewal through the previous payment's refund", async () => {
      await post("subscription.paid", previous).expect(200);
      await post("refund.created", refund("ref_part", 500, "active")).expect(
        200,
      );
      await post("refund.created", previousRefund).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: checkout.order.transaction,
        creem_paid_at: new Date(paidAt),
      });
      expect(notify).not.toHaveBeenCalled();
    });

    it.each([
      ["refund", "active"],
      ["payment", "active"],
      ["refund", "canceled"],
      ["payment", "canceled"],
    ])(
      "revokes a renewal with %s first and billing %s",
      async (first, status) => {
        await post("subscription.paid", previous).expect(200);
        if (first === "payment")
          await post("subscription.paid", paid()).expect(200);
        await post("refund.created", refund("ref_renew", 1210, status)).expect(
          200,
        );
        const live = status === "active";
        expect(await stored()).toMatchObject({
          plan: "free",
          current_period_end: null,
          creem_transaction_id: "tran_first",
          creem_paid_at: new Date(paidAt),
          creem_subscription_id: live ? subscription.id : null,
          creem_customer_id: live ? subscription.customer : null,
          creem_status: live ? "active" : null,
        });
        await post("subscription.paid", paid()).expect(200);
        await post("subscription.active", subscription).expect(200);
        await post("subscription.update", subscription).expect(200);
        await post("subscription.canceled", {
          ...paid(),
          status: "canceled",
        }).expect(200);
        await app.get(CreemService).downgradeCanceledSubscriptions();
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_status: null,
          creem_subscription_id: null,
          creem_customer_id: null,
          creem_transaction_id: "tran_first",
        });
        const [{ id }] = await adjustments();
        expect(notify.mock.calls).toEqual(
          live ? [[{ category: "creem_cancel_billing", id }]] : [],
        );
      },
    );

    it("revokes a lost renewal dispute before the payment arrives", async () => {
      await post("subscription.paid", previous).expect(200);
      await post("dispute.created", dispute).expect(200);
      await runDisputeLost([dispute.id], db.app, { notify } as never);
      await post("subscription.paid", paid()).expect(200);
      expect(await stored()).toMatchObject({
        plan: "free",
        creem_transaction_id: "tran_first",
        creem_paid_at: new Date(paidAt),
      });
      expect(notify.mock.calls.map(([alert]) => alert.category)).toEqual([
        "creem_dispute",
        "creem_cancel_billing",
      ]);
    });

    it.each([paidAt + 1, paidAt + 30000])(
      "keeps a cancellation without a payment pointer through a replay at %i",
      async (sentAt) => {
        await post(
          "subscription.active",
          subscription,
          "evt_active",
          true,
          paidAt,
        ).expect(200);
        await post(
          "subscription.canceled",
          {
            ...subscription,
            status: "canceled",
          },
          "evt_cancel",
          true,
          paidAt + 10000,
        ).expect(200);
        await app.get(CreemService).downgradeCanceledSubscriptions();
        await post(
          "subscription.paid",
          paid(),
          "evt_replay",
          true,
          sentAt,
        ).expect(200);
        expect(await stored()).toMatchObject({
          plan: "free",
          creem_subscription_id: null,
          creem_transaction_id: null,
        });
      },
    );

    it("protects a newer Business activation before its payment is linked", async () => {
      const business = {
        ...subscription,
        id: "sub_business",
        product: "prod_business",
        current_period_start_date: "2024-11-12T11:58:38.000Z",
        current_period_end_date: "2024-12-12T11:58:38.000Z",
      };
      await post("subscription.active", business).expect(200);
      await post("checkout.completed", checkout).expect(200);
      await post("refund.created", refund()).expect(200);
      expect(await stored()).toMatchObject({
        plan: "business",
        creem_subscription_id: business.id,
        creem_transaction_id: null,
      });
    });

    it("uses the active period until checkout identifies the payment", async () => {
      const active = {
        ...subscription,
        current_period_start_date: previous.current_period_end_date,
      };
      await post("subscription.active", active).expect(200);
      await post("subscription.paid", previous).expect(200);
      await post("refund.created", previousRefund).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: null,
        creem_paid_at: new Date(active.current_period_start_date),
      });
      await post("checkout.completed", {
        ...checkout,
        subscription: active,
      }).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: checkout.order.transaction,
      });
      expect(notify).not.toHaveBeenCalled();
    });

    it("keeps the newer payment through an older resend and refund", async () => {
      await post("subscription.paid", paid("tran_new", paidAt + 10000)).expect(
        200,
      );
      await post("subscription.paid", paid()).expect(200);
      await post("refund.created", refund()).expect(200);
      expect(await stored()).toMatchObject({
        plan: "pro",
        creem_transaction_id: "tran_new",
        creem_paid_at: new Date(paidAt + 10000),
      });
      expect(await adjustments()).toHaveLength(1);
    });

    it("keeps access for a dispute, alerts once, then resolves a loss once", async () => {
      await post("subscription.paid", paid()).expect(200);
      notify.mockImplementation(() => {
        throw new Error("offline");
      });
      await post("dispute.created", dispute).expect(200);
      await post("dispute.created", dispute).expect(200);
      const [adjustment] = await adjustments();
      expect(notify.mock.calls).toEqual([
        [{ category: "creem_dispute", id: adjustment.id }],
      ]);
      expect((await stored()).plan).toBe("pro");
      expect(await runDisputeLost([dispute.id], db.app)).toBe(true);
      const lost = (await adjustments())[0].resolved_lost_at;
      expect(lost).toBeInstanceOf(Date);
      expect(await runDisputeLost([dispute.id], db.app)).toBe(false);
      expect((await adjustments())[0].resolved_lost_at).toEqual(lost);
      await post("subscription.paid", paid()).expect(200);
      expect((await stored()).plan).toBe("free");
      await post("refund.created", refund()).expect(200);
      expect((await stored()).plan).toBe("free");
    });

    it("rejects a bad signature and acknowledges invalid objects without changes", async () => {
      await post("refund.created", refund(), "evt_bad", false).expect(400);
      await post("refund.created", { ...refund(), transaction: null }).expect(
        200,
      );
      expect(await adjustments()).toHaveLength(0);
    });

    it("rolls back the insert on a database error and retries successfully", async () => {
      await post("subscription.paid", paid()).expect(200);
      await db.admin.query(
        "ALTER TABLE user_subscriptions ADD CONSTRAINT simulate_failure CHECK (plan <> 'free')",
      );
      try {
        await post("refund.created", refund(), "evt_retry").expect(500);
        expect(await adjustments()).toHaveLength(0);
        expect((await stored()).plan).toBe("pro");
      } finally {
        await db.admin.query(
          "ALTER TABLE user_subscriptions DROP CONSTRAINT simulate_failure",
        );
      }
      await post("refund.created", refund(), "evt_retry").expect(200);
      expect((await stored()).plan).toBe("free");
    });
  },
);
