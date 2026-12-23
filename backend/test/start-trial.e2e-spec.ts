import "reflect-metadata";
import { randomUUID } from "crypto";
import { Logger } from "@nestjs/common";
import { User } from "../src/modules/users/entities/user.entity";
import { Product } from "../src/modules/products/entities/product.entity";
import { Order } from "../src/modules/orders/entities/order.entity";
import { UserSubscription } from "../src/modules/subscription/entities/user-subscription.entity";
import { SubscriptionService } from "../src/modules/subscription/subscription.service";
import { TrialService } from "../src/modules/subscription/trial/trial.service";
import {
  TRIAL_IP_KEY_PREFIX,
  TrialIpCounter,
  type TrialIpCounterPort,
} from "../src/modules/subscription/trial/trial-ip-counter";
import { createTrialRedis } from "../src/modules/subscription/trial/trial-redis";
import { TrialIpKeys } from "../src/modules/subscription/trial/trial-ip-keys";
import { CreemService } from "../src/modules/creem/creem.service";
import { CreemClient } from "../src/modules/creem/creem.client";
import { PLAN_LIMITS } from "../src/modules/subscription/config/plans.config";
import { readPlanLimits } from "../src/modules/subscription/plan-access";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { RestrictedAppDatabase } from "./helpers/restricted-app-database";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import { useFreePlanWithoutSubscription } from "./helpers/plan-overrides";

// Accounts here start without a subscription row and must read as free.
useFreePlanWithoutSubscription();

const SECRET = "test-only-validation-value-32-characters";
const PRO_PRODUCT = "prod_trial_e2e_pro";

/** Redis stands in as a map with the same reserve semantics; the window never ends here. */
class MemoryIpCounter implements TrialIpCounterPort {
  private readonly counts = new Map<string, number>();
  async read(key: string): Promise<number> {
    return this.counts.get(key) ?? 0;
  }
  async reserve(key: string, limit: number): Promise<boolean> {
    const count = (this.counts.get(key) ?? 0) + 1;
    if (count > limit) return false;
    this.counts.set(key, count);
    return true;
  }
  async release(key: string): Promise<void> {
    this.counts.set(key, Math.max(0, (this.counts.get(key) ?? 0) - 1));
  }
}

/** A documentation-range IPv4 address no earlier run used, since Redis outlives the database. */
const freshIp = (): string =>
  `198.18.${Math.floor(Math.random() * 256)}.${1 + Math.floor(Math.random() * 254)}`;

const settings = (values: Record<string, unknown>) =>
  ({ get: (key: string) => values[key] }) as never;

// The real trial, subscription and Creem services as a restricted role on a fully migrated
// database (M1 included), through the production tenant query context. Only Redis, the
// Creem HTTP client and the operator alert channel are doubles.
describeIsolatedPostgres(
  "own Start trial on PostgreSQL",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    let subscriptions: SubscriptionService;

    const newUser = async (): Promise<User> =>
      db.admin.getRepository(User).save({
        email: `${randomUUID()}@trial.invalid`,
        password: "fixture",
      });

    const trialService = (
      options: { enabled?: boolean; cap?: number } = {},
      counter: TrialIpCounterPort = new MemoryIpCounter(),
      alerts = { notify: jest.fn() },
    ) => ({
      alerts,
      service: new TrialService(
        settings({
          TRIAL_ENABLED: options.enabled,
          TRIAL_DAILY_CAP: options.cap ?? 10_000,
          JWT_SECRET: SECRET,
        }),
        db.app,
        counter,
        alerts as never,
      ),
    });

    const grantedToday = async (): Promise<number> => {
      const [{ count }] = await db.admin.query(
        `SELECT count(*)::int AS count FROM user_subscriptions
          WHERE trial_ends_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') + interval '14 days'`,
      );
      return count;
    };

    const endTrial = (userId: string) =>
      db.admin.query(
        `UPDATE user_subscriptions SET trial_ends_at = now() - interval '1 second' WHERE user_id = $1`,
        [userId],
      );

    beforeAll(async () => {
      db = await openMigratedAppDatabase(connection, "audit_trial");
      subscriptions = new SubscriptionService(
        db.app.getRepository(UserSubscription),
        db.app.getRepository(Product),
        db.app.getRepository(Order),
        db.app,
      );
    });

    afterAll(async () => {
      await db?.close();
    });

    beforeEach(() => {
      jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => jest.restoreAllMocks());

    it("adds the column and its partial index", async () => {
      const [index] = await db.admin.query(
        `SELECT indexdef FROM pg_indexes WHERE indexname = 'IDX_user_subscriptions_trial_ends_at'`,
      );
      expect(index.indexdef).toMatch(/WHERE \(trial_ends_at IS NOT NULL\)/);
    });

    it("unlocks Start while the trial runs and locks it again once it ends", async () => {
      const user = await newUser();
      const { service } = trialService();

      const result = await service.grant(user.id, "198.51.100.1");
      expect(result).toMatchObject({ outcome: "granted" });
      const endsAt = (result as { endsAt: Date }).endsAt.getTime();
      expect(endsAt - Date.now()).toBeGreaterThan(13.9 * 86_400_000);
      expect(endsAt - Date.now()).toBeLessThanOrEqual(14 * 86_400_000);

      await expect(readPlanLimits(db.app.manager, user.id)).resolves.toBe(
        PLAN_LIMITS.pro,
      );
      await expect(
        subscriptions.assertFeature(user.id, "suppliers", db.app.manager),
      ).resolves.toBeUndefined();
      await expect(subscriptions.getStatus(user.id)).resolves.toMatchObject({
        plan: "pro",
        paidPlan: "free",
        trial: { status: "active" },
        limits: PLAN_LIMITS.pro,
      });

      await endTrial(user.id);

      await expect(
        subscriptions.assertFeature(user.id, "suppliers", db.app.manager),
      ).rejects.toMatchObject({ errorCode: "PLAN_FEATURE_RESTRICTED" });
      await expect(subscriptions.getStatus(user.id)).resolves.toMatchObject({
        plan: "free",
        paidPlan: "free",
        trial: null,
        limits: PLAN_LIMITS.free,
      });
    });

    it("refuses a second trial, during it and after it", async () => {
      const user = await newUser();
      const { service } = trialService();

      await expect(service.grant(user.id, null)).resolves.toMatchObject({
        outcome: "granted",
      });
      await expect(service.grant(user.id, null)).resolves.toEqual({
        outcome: "ineligible",
      });
      await endTrial(user.id);
      await expect(service.grant(user.id, null)).resolves.toEqual({
        outcome: "ineligible",
      });
    });

    it("refuses an account that paid and was cancelled back to free", async () => {
      const user = await newUser();
      await subscriptions.getStatus(user.id); // the free row checkout links by
      const creem = new CreemService(
        settings({ BILLING_ENABLED: true, CREEM_PRO_PRODUCT_ID: PRO_PRODUCT }),
        db.app.getRepository(UserSubscription),
        { isConfigured: () => true } as unknown as CreemClient,
      );
      const subscription = {
        id: `sub_${randomUUID()}`,
        status: "active",
        product: { id: PRO_PRODUCT },
        customer: { id: "cust_trial" },
        current_period_end_date: new Date(Date.now() - 60_000).toISOString(),
        metadata: { userId: user.id },
      };
      // No created_at: creem_event_at stays empty, so only the sticky trial mark guards.
      await creem.handleWebhookEvent({
        id: "evt_paid",
        eventType: "subscription.paid",
        object: subscription,
      });
      await creem.handleWebhookEvent({
        id: "evt_canceled",
        eventType: "subscription.canceled",
        object: subscription,
      });
      await creem.downgradeCanceledSubscriptions();

      const row = await db.admin
        .getRepository(UserSubscription)
        .findOneByOrFail({ user_id: user.id });
      expect(row).toMatchObject({
        plan: "free",
        creem_subscription_id: null,
        creem_event_at: null,
      });
      expect(row.trial_ends_at).toBeInstanceOf(Date);

      const { service } = trialService();
      await expect(service.grant(user.id, null)).resolves.toEqual({
        outcome: "ineligible",
      });
      await expect(subscriptions.getStatus(user.id)).resolves.toMatchObject({
        plan: "free",
        trial: null,
      });
    });

    it("keeps a trial end set before the payment, and the paid plan wins", async () => {
      const user = await newUser();
      const { service } = trialService();
      const granted = await service.grant(user.id, null);
      const endsAt = (granted as { endsAt: Date }).endsAt;
      const creem = new CreemService(
        settings({ BILLING_ENABLED: true, CREEM_PRO_PRODUCT_ID: PRO_PRODUCT }),
        db.app.getRepository(UserSubscription),
        { isConfigured: () => true } as unknown as CreemClient,
      );

      await creem.handleWebhookEvent({
        id: "evt_paid_in_trial",
        eventType: "subscription.paid",
        created_at: Date.now(),
        object: {
          id: `sub_${randomUUID()}`,
          status: "active",
          product: { id: PRO_PRODUCT },
          metadata: { userId: user.id },
        },
      });

      const row = await db.admin
        .getRepository(UserSubscription)
        .findOneByOrFail({ user_id: user.id });
      expect(row.trial_ends_at?.getTime()).toBe(endsAt.getTime());
      await expect(subscriptions.getStatus(user.id)).resolves.toMatchObject({
        plan: "pro",
        paidPlan: "pro",
        trial: null,
      });
    });

    it("grants exactly one of many concurrent requests", async () => {
      const user = await newUser();
      const { service } = trialService();

      const results = await Promise.all(
        Array.from({ length: 6 }, () => service.grant(user.id, null)),
      );

      expect(results.filter((r) => r.outcome === "granted")).toHaveLength(1);
      expect(results.filter((r) => r.outcome === "ineligible")).toHaveLength(5);
    });

    it("allows three trials per address in the window and refuses the fourth", async () => {
      const { service } = trialService();
      const users = await Promise.all([1, 2, 3, 4, 5].map(() => newUser()));

      for (const user of users.slice(0, 3))
        await expect(
          service.grant(user.id, "2001:db8:1:2::10"),
        ).resolves.toMatchObject({ outcome: "granted" });
      // Same /64, another address: the same subject.
      await expect(
        service.grant(users[3].id, "2001:db8:1:2::99"),
      ).resolves.toEqual({ outcome: "refused", reason: "ip_cap" });
      await expect(
        service.statusFor(
          await db.app
            .getRepository(UserSubscription)
            .findOneBy({ user_id: users[3].id }),
          "2001:db8:1:2::99",
        ),
      ).resolves.toEqual({ status: "unavailable" });
      await expect(
        service.grant(users[4].id, "2001:db8:1:3::10"),
      ).resolves.toMatchObject({ outcome: "granted" });
    });

    it("grants at most three of many concurrent requests from one address, on real Redis", async () => {
      const redis = createTrialRedis(
        settings({
          REDIS_HOST: process.env.REDIS_HOST ?? "localhost",
          REDIS_PORT: Number(process.env.REDIS_PORT ?? 6379),
        }),
      );
      const counter = new TrialIpCounter(redis);
      const ip = freshIp();
      const { service } = trialService({}, counter);
      const users = await Promise.all(
        Array.from({ length: 8 }, () => newUser()),
      );
      try {
        if (redis.status !== "ready")
          await new Promise((resolve) => redis.once("ready", resolve));

        const results = await Promise.all(
          users.map((user) => service.grant(user.id, ip)),
        );

        expect(results.filter((r) => r.outcome === "granted")).toHaveLength(3);
        expect(results.filter((r) => r.outcome === "refused")).toEqual(
          Array.from({ length: 5 }, () => ({
            outcome: "refused",
            reason: "ip_cap",
          })),
        );
        const key = new TrialIpKeys(SECRET).forIp(ip);
        await expect(counter.read(key)).resolves.toBe(3);
        const ttl = await redis.ttl(TRIAL_IP_KEY_PREFIX + key);
        expect(ttl).toBeGreaterThan(0);
        expect(ttl).toBeLessThanOrEqual(86_400);
      } finally {
        await redis.del(
          TRIAL_IP_KEY_PREFIX + new TrialIpKeys(SECRET).forIp(ip),
        );
        redis.disconnect();
      }
    });

    it("gives the address its slot back when the grant is refused after the reservation", async () => {
      const counter = new MemoryIpCounter();
      const cap = await grantedToday();
      const { service } = trialService({ cap }, counter);
      const user = await newUser();

      await expect(service.grant(user.id, "198.51.100.77")).resolves.toEqual({
        outcome: "refused",
        reason: "daily_cap",
      });
      await expect(
        counter.read(new TrialIpKeys(SECRET).forIp("198.51.100.77")),
      ).resolves.toBe(0);
    });

    it("stops at the daily cap and alerts the operator once", async () => {
      const cap = (await grantedToday()) + 2;
      const { service, alerts } = trialService({ cap });
      const [first, second, third] = await Promise.all(
        [1, 2, 3].map(() => newUser()),
      );

      await expect(service.grant(first.id, null)).resolves.toMatchObject({
        outcome: "granted",
      });
      expect(alerts.notify).not.toHaveBeenCalled();
      await expect(service.grant(second.id, null)).resolves.toMatchObject({
        outcome: "granted",
      });
      expect(alerts.notify).toHaveBeenCalledTimes(1);
      expect(alerts.notify).toHaveBeenCalledWith({
        category: "trial_cap",
        id: new Date().toISOString().slice(0, 10),
      });
      await expect(service.grant(third.id, null)).resolves.toEqual({
        outcome: "refused",
        reason: "daily_cap",
      });
      expect(alerts.notify).toHaveBeenCalledTimes(1);

      const thirdRow = await db.admin
        .getRepository(UserSubscription)
        .findOneBy({ user_id: third.id });
      expect(thirdRow?.trial_ends_at ?? null).toBeNull();
      await expect(service.statusFor(thirdRow, null)).resolves.toEqual({
        status: "unavailable",
      });
    });

    it("grants nothing while the kill switch is off, and running trials go on", async () => {
      const running = await newUser();
      await trialService().service.grant(running.id, null);
      const fresh = await newUser();
      const { service } = trialService({ enabled: false });

      await expect(service.grant(fresh.id, null)).resolves.toEqual({
        outcome: "refused",
        reason: "disabled",
      });
      await expect(service.statusFor(null, null)).resolves.toEqual({
        status: "unavailable",
      });
      await expect(readPlanLimits(db.app.manager, running.id)).resolves.toBe(
        PLAN_LIMITS.pro,
      );
    });
  },
);
