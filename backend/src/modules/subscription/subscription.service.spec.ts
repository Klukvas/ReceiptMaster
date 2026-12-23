import { SubscriptionService } from "./subscription.service";
import {
  PlanName,
  UserSubscription,
} from "./entities/user-subscription.entity";
import { Product } from "../products/entities/product.entity";
import { Recipient } from "../recipients/entities/recipient.entity";
import { PLAN_LIMITS } from "./config/plans.config";
import { subscriptionStatusSchema } from "../../openapi/api-components";

const USER_ID = "user-1";

const DAY_MS = 86_400_000;

const subscriptionRow = (
  plan: PlanName,
  trialEndsAt: Date | null = null,
): Partial<UserSubscription> => ({
  id: "sub-1",
  user_id: USER_ID,
  plan,
  creem_status: null,
  creem_subscription_id: null,
  creem_customer_id: null,
  creem_event_at: null,
  current_period_end: null,
  trial_ends_at: trialEndsAt,
});

/** A manager as the service sees it inside a caller's transaction. */
function txManager(
  plan: PlanName | null,
  counted = 0,
  trialEndsAt: Date | null = null,
) {
  const orderQuery = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(counted),
  };
  return {
    query: jest.fn().mockResolvedValue([]),
    findOne: jest
      .fn()
      .mockResolvedValue(plan ? subscriptionRow(plan, trialEndsAt) : null),
    count: jest.fn().mockResolvedValue(counted),
    createQueryBuilder: jest.fn().mockReturnValue(orderQuery),
    orderQuery,
  };
}

function setup(
  plan: PlanName | null = "free",
  trialEndsAt: Date | null = null,
  trials?: { statusFor: jest.Mock },
) {
  const insert = {
    insert: jest.fn().mockReturnThis(),
    into: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    orIgnore: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue(undefined),
  };
  const row = plan ? subscriptionRow(plan, trialEndsAt) : null;
  const subscriptionRepo = {
    findOne: jest.fn().mockResolvedValue(row),
    findOneOrFail: jest
      .fn()
      .mockResolvedValue(row ?? subscriptionRow("free", trialEndsAt)),
    createQueryBuilder: jest.fn().mockReturnValue(insert),
  };
  const orderQuery = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getCount: jest.fn().mockResolvedValue(3),
  };
  const dataSource = { manager: txManager(plan, 4, trialEndsAt) };
  const service = new SubscriptionService(
    subscriptionRepo as never,
    { count: jest.fn().mockResolvedValue(7) } as never,
    { createQueryBuilder: jest.fn().mockReturnValue(orderQuery) } as never,
    dataSource as never,
    trials as never,
  );
  return { service, subscriptionRepo, insert, orderQuery, dataSource };
}

describe("SubscriptionService.getStatus", () => {
  it("reports the plan, its limits and the three usage counts", async () => {
    const { service } = setup("pro");

    await expect(service.getStatus(USER_ID)).resolves.toEqual({
      plan: "pro",
      paidPlan: "pro",
      trial: null,
      usage: { productsCount: 7, ordersThisMonth: 3, recipientsCount: 4 },
      limits: PLAN_LIMITS.pro,
      billingStatus: null,
      currentPeriodEnd: null,
      hasBillingSubscription: false,
    });
  });

  it("creates a free row for an account that has none: billing links by that row", async () => {
    const { service, subscriptionRepo, insert } = setup(null);

    const status = await service.getStatus(USER_ID);

    expect(status.plan).toBe("free");
    expect(insert.values).toHaveBeenCalledWith({
      user_id: USER_ID,
      plan: "free",
    });
    expect(subscriptionRepo.findOneOrFail).toHaveBeenCalled();
  });

  it("does not count cancelled orders toward the month", async () => {
    const { service, orderQuery } = setup("free");

    await service.getStatus(USER_ID);

    expect(orderQuery.andWhere).toHaveBeenCalledWith(
      "order.status <> :cancelled",
      { cancelled: "cancelled" },
    );
  });
});

describe("SubscriptionService.getStatus during the own trial", () => {
  const now = Date.now();

  it.each([
    ["a week before the end", now + 7 * DAY_MS, "pro"],
    ["a minute before the end", now + 60_000, "pro"],
    ["at the end", now, "free"],
    ["after the end", now - DAY_MS, "free"],
  ] as const)(
    "%s: plan %s, paidPlan stays free",
    async (_name, endsAt, plan) => {
      jest.useFakeTimers({ now, doNotFake: ["nextTick", "setImmediate"] });
      try {
        const { service } = setup("free", new Date(endsAt));

        const status = await service.getStatus(USER_ID);

        expect(status.plan).toBe(plan);
        expect(status.paidPlan).toBe("free");
        expect(status.limits).toBe(PLAN_LIMITS[plan]);
        expect(status.trial).toEqual(
          plan === "pro"
            ? { status: "active", endsAt: new Date(endsAt).toISOString() }
            : null,
        );
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it("never lowers a paid plan, and reports no trial beside it", async () => {
    const { service } = setup("business", new Date(Date.now() + DAY_MS));

    await expect(service.getStatus(USER_ID)).resolves.toMatchObject({
      plan: "business",
      paidPlan: "business",
      trial: null,
      limits: PLAN_LIMITS.business,
    });
  });

  it("asks the trial service for the trial with the caller's address", async () => {
    const trials = {
      statusFor: jest.fn().mockResolvedValue({ status: "unavailable" }),
    };
    const { service } = setup("free", null, trials);

    const status = await service.getStatus(USER_ID, "203.0.113.7");

    expect(status.trial).toEqual({ status: "unavailable" });
    expect(trials.statusFor).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: USER_ID, trial_ends_at: null }),
      "203.0.113.7",
      expect.any(Date),
    );
  });

  it("matches the documented status shape", async () => {
    const endsAt = new Date(Date.now() + DAY_MS);
    for (const status of [
      await setup("free", endsAt).service.getStatus(USER_ID),
      await setup("business").service.getStatus(USER_ID),
    ]) {
      const wire = JSON.parse(JSON.stringify(status));
      expect(subscriptionStatusSchema.strict().parse(wire)).toEqual(wire);
    }
  });

  it("applies the trial to the monthly order quota outside a transaction", async () => {
    const { service, orderQuery } = setup(
      "free",
      new Date(Date.now() + DAY_MS),
    );
    orderQuery.getCount.mockResolvedValue(PLAN_LIMITS.free.maxOrdersPerMonth);

    await expect(
      service.assertCanCreateOrder(USER_ID),
    ).resolves.toBeUndefined();
  });

  it("refuses at the free order quota once the trial is over", async () => {
    const { service, orderQuery } = setup("free", new Date(Date.now() - 1));
    orderQuery.getCount.mockResolvedValue(PLAN_LIMITS.free.maxOrdersPerMonth);

    await expect(service.assertCanCreateOrder(USER_ID)).rejects.toMatchObject({
      errorCode: "ORDER_MONTHLY_LIMIT_EXCEEDED",
    });
  });

  it("applies the trial to quota checks inside a transaction", async () => {
    const { service } = setup("free");
    const limit = PLAN_LIMITS.free.maxProducts ?? 0;

    await expect(
      service.assertCanCreateProductInTx(
        txManager("free", limit, new Date(Date.now() + DAY_MS)) as never,
        USER_ID,
      ),
    ).resolves.toBeUndefined();
    await expect(
      service.assertCanCreateProductInTx(
        txManager("free", limit, new Date(Date.now() - DAY_MS)) as never,
        USER_ID,
      ),
    ).rejects.toMatchObject({ errorCode: "PRODUCT_LIMIT_EXCEEDED" });
  });
});

describe("SubscriptionService quotas inside a transaction", () => {
  const { service } = setup();

  it.each([
    ["product", "product-quota", "assertCanCreateProductInTx"],
    ["recipient", "recipient-quota", "assertCanCreateRecipientInTx"],
    ["order", "order-monthly-quota", "assertCanCreateOrderInTx"],
  ] as const)(
    "takes the per-user %s lock before it reads the plan",
    async (_name, lockName, method) => {
      const manager = txManager("free", 0);

      await service[method](manager as never, USER_ID);

      expect(manager.query).toHaveBeenCalledWith(
        "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))",
        [lockName, USER_ID],
      );
      expect(manager.query.mock.invocationCallOrder[0]).toBeLessThan(
        manager.findOne.mock.invocationCallOrder[0],
      );
    },
  );

  it.each([
    ["free", 9, 10],
    ["pro", 499, 500],
  ] as const)(
    "allows a product below the %s limit and refuses one at it",
    async (plan, below, limit) => {
      await expect(
        service.assertCanCreateProductInTx(
          txManager(plan, below) as never,
          USER_ID,
        ),
      ).resolves.toBeUndefined();
      await expect(
        service.assertCanCreateProductInTx(
          txManager(plan, limit) as never,
          USER_ID,
        ),
      ).rejects.toMatchObject({
        errorCode: "PRODUCT_LIMIT_EXCEEDED",
        statusCode: 402,
      });
    },
  );

  it("counts products without soft-deleted ones and skips the count where there is no limit", async () => {
    const limited = txManager("free", 0);
    await service.assertCanCreateProductInTx(limited as never, USER_ID);
    expect(limited.count).toHaveBeenCalledWith(Product, {
      where: { user_id: USER_ID },
    });

    const unlimited = txManager("business", 9999);
    await service.assertCanCreateProductInTx(unlimited as never, USER_ID);
    expect(unlimited.count).not.toHaveBeenCalled();
  });

  it.each([
    ["free", 10],
    ["pro", 300],
  ] as const)(
    "refuses a recipient at the %s limit and names the limit",
    async (plan, limit) => {
      const manager = txManager(plan, limit);

      await expect(
        service.assertCanCreateRecipientInTx(manager as never, USER_ID),
      ).rejects.toMatchObject({
        errorCode: "RECIPIENT_LIMIT_EXCEEDED",
        statusCode: 402,
        details: { limit },
      });
      expect(manager.count).toHaveBeenCalledWith(Recipient, {
        where: { user_id: USER_ID },
      });
    },
  );

  it("does not limit recipients on the top plan", async () => {
    const manager = txManager("business", 100_000);

    await expect(
      service.assertCanCreateRecipientInTx(manager as never, USER_ID),
    ).resolves.toBeUndefined();
    expect(manager.count).not.toHaveBeenCalled();
  });

  it.each([
    ["free", 20],
    ["pro", 150],
    ["business", 1500],
  ] as const)(
    "refuses an order at the %s monthly limit of %i",
    async (plan, limit) => {
      await expect(
        service.assertCanCreateOrderInTx(
          txManager(plan, limit - 1) as never,
          USER_ID,
        ),
      ).resolves.toBeUndefined();
      await expect(
        service.assertCanCreateOrderInTx(
          txManager(plan, limit) as never,
          USER_ID,
        ),
      ).rejects.toMatchObject({
        errorCode: "ORDER_MONTHLY_LIMIT_EXCEEDED",
        statusCode: 402,
      });
    },
  );

  it("treats a missing subscription row as free without creating one", async () => {
    const { service: fresh, subscriptionRepo } = setup(null);

    await expect(
      fresh.assertCanCreateProductInTx(txManager(null, 10) as never, USER_ID),
    ).rejects.toMatchObject({ errorCode: "PRODUCT_LIMIT_EXCEEDED" });
    expect(subscriptionRepo.createQueryBuilder).not.toHaveBeenCalled();
  });
});

describe("SubscriptionService templates and features", () => {
  it("lists the templates of each plan: one, ten, and all", async () => {
    await expect(
      setup("free").service.getAllowedTemplateIds(USER_ID),
    ).resolves.toEqual(["standard"]);
    await expect(
      setup("pro").service.getAllowedTemplateIds(USER_ID),
    ).resolves.toHaveLength(10);
    await expect(
      setup("business").service.getAllowedTemplateIds(USER_ID),
    ).resolves.toBeNull();
  });

  it.each([
    ["free", "standard", true],
    ["free", "compact", false],
    ["pro", "proforma", true],
    ["pro", "branded", false],
    ["business", "branded", true],
  ] as const)("%s plan, template %s: allowed=%s", async (plan, id, allowed) => {
    const attempt = setup(plan).service.assertCanUseTemplate(USER_ID, id);

    if (allowed) await expect(attempt).resolves.toBeUndefined();
    else
      await expect(attempt).rejects.toMatchObject({
        errorCode: "TEMPLATE_PLAN_RESTRICTED",
        statusCode: 402,
      });
  });

  it("refuses a feature the plan lacks and names it for the client", async () => {
    await expect(
      setup("free").service.assertFeature(USER_ID, "suppliers"),
    ).rejects.toMatchObject({
      errorCode: "PLAN_FEATURE_RESTRICTED",
      statusCode: 402,
      details: { feature: "suppliers" },
    });
    await expect(
      setup("pro").service.assertFeature(USER_ID, "suppliers"),
    ).resolves.toBeUndefined();
  });

  it("reads limits without creating a subscription row", async () => {
    const { service, subscriptionRepo } = setup(null);

    await expect(service.getPlanLimits(USER_ID)).resolves.toBe(
      PLAN_LIMITS.free,
    );
    expect(subscriptionRepo.createQueryBuilder).not.toHaveBeenCalled();
  });
});
