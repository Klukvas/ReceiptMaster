import { UserSubscription } from "../subscription/entities/user-subscription.entity";
import {
  BUSINESS_PRODUCT,
  EVENT_AT,
  MINUTE,
  event,
  linked,
  makeSubscription,
  setup,
  subscriptionPayload,
} from "../../../test/helpers/creem-service";

const DAY = 86_400_000;
const PAID_AT = EVENT_AT - 2 * MINUTE;

/** A payload whose last payment is a new transaction, sent before the stored event. */
const newPayment = (overrides: Record<string, unknown> = {}) =>
  subscriptionPayload({
    last_transaction: { id: "tran_new", status: "paid", created_at: PAID_AT },
    ...overrides,
  });

const lateEvent = (eventType: string, object: unknown) =>
  event(eventType, object, EVENT_AT - MINUTE);

const ending = (status: "canceled" | "paused", overrides = {}) =>
  linked({
    creem_status: status,
    creem_event_at: new Date(EVENT_AT),
    creem_transaction_id: "tran_old",
    creem_paid_at: new Date(PAID_AT - 30 * DAY),
    ...overrides,
  } as Partial<UserSubscription>);

describe("CreemService late payment of a new transaction", () => {
  it.each([
    ["canceled", "subscription.paid"],
    ["paused", "subscription.paid"],
    ["canceled", "subscription.past_due"],
    ["paused", "subscription.scheduled_cancel"],
    ["canceled", "subscription.update"],
  ] as const)(
    "a %s row stays ending through a late %s",
    async (status, eventType) => {
      const { service, repository } = setup();
      repository.findOne.mockResolvedValue(ending(status));

      await service.handleWebhookEvent(
        lateEvent(eventType, newPayment({ product: { id: BUSINESS_PRODUCT } })),
      );

      expect(repository.update).toHaveBeenCalledTimes(1);
      expect(repository.update).toHaveBeenCalledWith(
        { id: "row-1" },
        expect.objectContaining({
          creem_status: status,
          plan: "pro",
          creem_transaction_id: "tran_new",
          creem_paid_at: new Date(PAID_AT),
          creem_event_at: new Date(EVENT_AT),
        }),
      );
    },
  );

  it("grants the plan to a refunded row of the same subscription but keeps it canceled", async () => {
    const { service, repository } = setup();
    repository.findOne.mockResolvedValue(
      ending("canceled", { plan: "free", current_period_end: null }),
    );

    await service.handleWebhookEvent(
      lateEvent("subscription.paid", newPayment()),
    );

    expect(repository.update).toHaveBeenCalledWith(
      { id: "row-1" },
      expect.objectContaining({
        creem_status: "canceled",
        plan: "pro",
        creem_transaction_id: "tran_new",
      }),
    );
  });

  it.each([null, "sub_other"])(
    "grants nothing on a row linked to %s when the paid period is over",
    async (linkedTo) => {
      const { service, repository } = setup();
      repository.findOne.mockResolvedValue(
        makeSubscription({
          creem_subscription_id: linkedTo,
          creem_event_at: new Date(EVENT_AT),
          creem_transaction_id: "tran_old",
        } as Partial<UserSubscription>),
      );

      await service.handleWebhookEvent(
        lateEvent(
          "subscription.paid",
          newPayment({
            current_period_end_date: new Date(Date.now() - DAY).toISOString(),
          }),
        ),
      );

      expect(repository.update).not.toHaveBeenCalled();
    },
  );

  const running = () =>
    newPayment({
      current_period_end_date: new Date(Date.now() + DAY).toISOString(),
    });
  const review = [[{ category: "creem_payment_review", id: "row-1" }]];

  it.each([
    ["a refund", true],
    ["the hourly downgrade", false],
  ])(
    "grants a late payment after %s unlinked the row only until its period ends",
    async (_, refunded) => {
      const { service, repository, alerts } = setup();
      repository.findOne.mockResolvedValue(
        makeSubscription({
          creem_event_at: new Date(EVENT_AT),
          creem_transaction_id: "tran_old",
          creem_paid_at: new Date(PAID_AT - 30 * DAY),
        } as Partial<UserSubscription>),
      );
      // The subscription-wide lookup finds the earlier payment's full refund.
      repository.manager.query.mockImplementation(
        async (sql: string, params: unknown[]) =>
          refunded && sql.includes("creem_adjustments") && params[0] === null
            ? [
                {
                  transactionId: "tran_old",
                  paidAt: new Date(PAID_AT - 30 * DAY),
                  canceled: true,
                },
              ]
            : [],
      );

      await service.handleWebhookEvent(
        lateEvent("subscription.paid", running()),
      );

      expect(repository.update).toHaveBeenCalledTimes(1);
      expect(repository.update).toHaveBeenCalledWith(
        { id: "row-1" },
        expect.objectContaining({
          creem_status: "canceled",
          plan: "pro",
          creem_subscription_id: "sub_1",
          creem_transaction_id: "tran_new",
          creem_event_at: new Date(EVENT_AT),
        }),
      );
      expect(alerts.notify.mock.calls).toEqual(review);
    },
  );

  it("keeps a late payment on a row of another canceled subscription canceled", async () => {
    const { service, repository, alerts } = setup();
    repository.findOne.mockResolvedValue(
      ending("canceled", { creem_subscription_id: "sub_other" }),
    );

    await service.handleWebhookEvent(lateEvent("subscription.paid", running()));

    expect(repository.update).toHaveBeenCalledWith(
      { id: "row-1" },
      expect.objectContaining({
        creem_status: "canceled",
        creem_subscription_id: "sub_1",
        creem_transaction_id: "tran_new",
      }),
    );
    expect(alerts.notify.mock.calls).toEqual(review);
  });

  it("restores active from a fresh payment after such a late grant", async () => {
    const { service, repository, alerts } = setup();
    repository.findOne.mockResolvedValue(
      ending("canceled", { creem_paid_at: new Date(PAID_AT) }),
    );

    await service.handleWebhookEvent(
      event(
        "subscription.paid",
        newPayment({
          last_transaction: {
            id: "tran_next",
            status: "paid",
            created_at: EVENT_AT + MINUTE,
          },
        }),
        EVENT_AT + 2 * MINUTE,
      ),
    );

    expect(repository.update).toHaveBeenCalledWith(
      { id: "row-1" },
      expect.objectContaining({
        creem_status: "active",
        creem_transaction_id: "tran_next",
        creem_event_at: new Date(EVENT_AT + 2 * MINUTE),
      }),
    );
    expect(alerts.notify).not.toHaveBeenCalled();
  });

  it("raises no review for a late payment of the row's own subscription", async () => {
    const { service, repository, alerts } = setup();
    repository.findOne.mockResolvedValue(ending("canceled"));

    await service.handleWebhookEvent(lateEvent("subscription.paid", running()));

    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(alerts.notify).not.toHaveBeenCalled();
  });
});
