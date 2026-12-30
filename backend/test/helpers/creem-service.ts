import { CreemService } from "../../src/modules/creem/creem.service";
import { CreemClient } from "../../src/modules/creem/creem.client";
import { UserSubscription } from "../../src/modules/subscription/entities/user-subscription.entity";

export const USER_ID = "a1b2c3d4-e5f6-4890-abcd-ef1234567890";
export const USER_EMAIL = "test@example.com";
export const WEBHOOK_SECRET = "whsec_test";
export const PRO_PRODUCT = "prod_pro_123";
export const BUSINESS_PRODUCT = "prod_biz_456";
export const PERIOD_END = "2026-12-18T10:00:00.000Z";
export const EVENT_AT = Date.parse("2026-11-18T10:00:00.000Z");
export const MINUTE = 60_000;

type ConfigValues = Record<string, string | boolean | undefined>;

export const makeSubscription = (
  overrides: Partial<UserSubscription> = {},
): UserSubscription =>
  ({
    id: "row-1",
    user_id: USER_ID,
    plan: "free",
    creem_customer_id: null,
    creem_subscription_id: null,
    creem_status: null,
    creem_event_at: null,
    current_period_end: null,
    trial_ends_at: null,
    ...overrides,
  }) as UserSubscription;

export const linked = (overrides: Partial<UserSubscription> = {}) =>
  makeSubscription({
    plan: "pro",
    creem_customer_id: "cust_1",
    creem_subscription_id: "sub_1",
    creem_status: "active",
    creem_event_at: new Date(EVENT_AT - MINUTE),
    current_period_end: new Date("2026-11-18T10:00:00.000Z"),
    ...overrides,
  });

export function setup(configOverrides: ConfigValues = {}, isConfigured = true) {
  const config: ConfigValues = {
    BILLING_ENABLED: true,
    CREEM_API_KEY: "creem_test_key",
    CREEM_WEBHOOK_SECRET: WEBHOOK_SECRET,
    CREEM_ENVIRONMENT: "test",
    CREEM_PRO_PRODUCT_ID: PRO_PRODUCT,
    CREEM_BUSINESS_PRODUCT_ID: BUSINESS_PRODUCT,
    FRONTEND_URL: "https://app.example.test",
    ...configOverrides,
  };
  const queryBuilder = {
    update: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue({ affected: 0 }),
  };
  const alerts = { notify: jest.fn() };
  const manager = {
    getRepository: () => repository,
    query: jest.fn().mockResolvedValue([]),
    transaction: jest.fn((work) => work(manager)),
  };
  const repository = {
    manager,
    findOneBy: jest.fn().mockResolvedValue(null),
    findOne: jest.fn().mockResolvedValue(makeSubscription()),
    update: jest.fn().mockResolvedValue({ affected: 1 }),
    createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
  };
  const client = {
    isConfigured: jest.fn().mockReturnValue(isConfigured),
    createCheckout: jest.fn().mockResolvedValue({
      checkoutUrl: "https://checkout.creem.io/ch_1",
      discountApplied: false,
    }),
    createPortalLink: jest
      .fn()
      .mockResolvedValue("https://creem.io/my-orders/login/abc"),
  };
  const service = new CreemService(
    {
      get: (key: string, fallback?: unknown) => config[key] ?? fallback,
    } as never,
    repository as never,
    client as unknown as CreemClient,
    alerts as never,
  );
  return { service, repository, client, queryBuilder, alerts };
}

export const subscriptionPayload = (
  overrides: Record<string, unknown> = {},
) => ({
  id: "sub_1",
  status: "active",
  product: { id: PRO_PRODUCT, name: "Pro" },
  customer: { id: "cust_1", email: USER_EMAIL },
  current_period_end_date: PERIOD_END,
  metadata: { userId: USER_ID },
  ...overrides,
});

export const event = (
  eventType: string,
  object: unknown,
  createdAt: number | undefined = EVENT_AT,
) => ({ id: "evt_1", eventType, created_at: createdAt, object });
