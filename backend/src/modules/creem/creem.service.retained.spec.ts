import { UserSubscription } from "../subscription/entities/user-subscription.entity";
import {
  EVENT_AT,
  MINUTE,
  USER_ID,
  event,
  linked,
  makeSubscription,
  setup,
  subscriptionPayload,
} from "../../../test/helpers/creem-service";

/** A free row whose payment was fully refunded, still linked to its live subscription. */
const reversed = (overrides: Partial<UserSubscription> = {}) =>
  linked({
    plan: "free",
    creem_status: "active",
    creem_transaction_id: "tran_first",
    creem_event_at: new Date(EVENT_AT - MINUTE),
    current_period_end: null,
    ...overrides,
  });

function withReversal(row: UserSubscription) {
  const context = setup();
  context.repository.findOne.mockResolvedValue(row);
  context.repository.manager.query.mockResolvedValue([
    { transactionId: "tran_first" },
  ]);
  return context;
}

describe("CreemService retained link after a reversal", () => {
  it.each([
    ["subscription.paused", "active", "paused"],
    ["subscription.past_due", "active", "past_due"],
    ["subscription.active", "paused", "active"],
    ["subscription.update", "paused", "active"],
  ] as const)(
    "stores a newer %s on a %s row without granting",
    async (eventType, from, to) => {
      const { service, repository } = withReversal(
        reversed({ creem_status: from }),
      );

      await service.handleWebhookEvent(event(eventType, subscriptionPayload()));

      expect(repository.update).toHaveBeenCalledTimes(1);
      expect(repository.update).toHaveBeenCalledWith("row-1", {
        creem_status: to,
        creem_event_at: new Date(EVENT_AT),
      });
    },
  );

  it("unlinks on a newer cancellation and keeps its time", async () => {
    const { service, repository } = withReversal(reversed());

    await service.handleWebhookEvent(
      event("subscription.canceled", subscriptionPayload()),
    );

    expect(repository.update).toHaveBeenCalledWith("row-1", {
      creem_status: null,
      creem_subscription_id: null,
      creem_customer_id: null,
      creem_event_at: new Date(EVENT_AT),
    });
  });

  it("moves nothing for a late payment of the refunded subscription", async () => {
    const { service, repository } = withReversal(
      reversed({ creem_status: "paused", creem_event_at: new Date(EVENT_AT) }),
    );

    await service.handleWebhookEvent(
      event(
        "subscription.paid",
        subscriptionPayload({
          last_transaction: { id: "tran_new", status: "paid", created_at: 1 },
        }),
        EVENT_AT - MINUTE,
      ),
    );

    expect(repository.update).not.toHaveBeenCalled();
  });
});

describe("CreemService ending status before the first payment", () => {
  const paused = (createdAt = EVENT_AT, payload = subscriptionPayload()) =>
    event("subscription.paused", payload, createdAt);

  function unlinked(row: UserSubscription) {
    const context = setup();
    // No row is linked to the subscription yet; the user's row is found by metadata.
    context.repository.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(row);
    return context;
  }

  it("links the user's free row with the status and event time only", async () => {
    const { service, repository } = unlinked(makeSubscription());

    await service.handleWebhookEvent(paused());

    expect(repository.findOne).toHaveBeenLastCalledWith({
      where: { user_id: USER_ID },
      lock: { mode: "pessimistic_write" },
    });
    expect(repository.update).toHaveBeenCalledWith("row-1", {
      creem_subscription_id: "sub_1",
      creem_customer_id: "cust_1",
      creem_status: "paused",
      creem_event_at: new Date(EVENT_AT),
    });
  });

  it.each([
    ["a paid row", makeSubscription({ plan: "business" })],
    ["a row linked meanwhile", linked({ plan: "free" })],
    [
      "a row with a newer event",
      makeSubscription({ creem_event_at: new Date(EVENT_AT) }),
    ],
  ])("leaves %s alone", async (_, row) => {
    const { service, repository } = unlinked(row);

    await service.handleWebhookEvent(paused());

    expect(repository.update).not.toHaveBeenCalled();
  });

  it.each([
    [
      "no user in the metadata",
      paused(EVENT_AT, subscriptionPayload({ metadata: null })),
    ],
    [
      "a status that keeps billing",
      event("subscription.past_due", subscriptionPayload()),
    ],
  ])("does not look further with %s", async (_, delivered) => {
    const { service, repository } = unlinked(makeSubscription());

    await service.handleWebhookEvent(delivered);

    expect(repository.findOne).toHaveBeenCalledTimes(1);
    expect(repository.update).not.toHaveBeenCalled();
  });
});
