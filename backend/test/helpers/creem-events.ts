// Relevant fields from https://docs.creem.io/code/webhooks with synthetic identifiers.
export const userId = "9246177b-c53a-4f0a-a91b-29cb3a64c1f6";
export const paidAt = 1728734327109;
export const subscription = {
  id: "sub_first",
  object: "subscription",
  product: "prod_pro",
  customer: "cust_one",
  status: "active",
  current_period_end_date: "2024-11-12T11:58:38.000Z",
  metadata: { userId },
};
const customer = { object: "customer", id: subscription.customer };
const order = {
  id: "ord_first",
  object: "order",
  transaction: "tran_first",
  status: "paid",
  customer: customer.id,
  product: subscription.product,
  amount: 1000,
  amount_paid: 1210,
  currency: "EUR",
  created_at: "2024-10-12T11:58:33.097Z",
};
export const checkout = {
  id: "ch_first",
  object: "checkout",
  request_id: userId,
  subscription,
  order,
  customer,
  product: { id: subscription.product },
  metadata: { userId },
  status: "completed",
};
export const transaction = {
  id: order.transaction,
  object: "transaction",
  amount: 1000,
  amount_paid: 1210,
  currency: "EUR",
  status: "paid",
  refunded_amount: null,
  order: order.id,
  subscription: subscription.id,
  customer: null,
  created_at: paidAt,
};
export function paid(id = transaction.id, timestamp = paidAt) {
  return {
    ...subscription,
    product: checkout.product,
    customer,
    last_transaction_id: id,
    last_transaction: { ...transaction, id, created_at: timestamp },
    last_transaction_date: new Date(timestamp).toISOString(),
  };
}

export const undated = (id = transaction.id) => ({
  ...subscription,
  last_transaction_id: id,
  last_transaction: { ...transaction, id, created_at: null },
});

const related = {
  checkout: {
    ...checkout,
    order: order.id,
    customer: customer.id,
    subscription: subscription.id,
    product: subscription.product,
  },
  order,
  customer,
  created_at: paidAt + 24000,
};

export function refund(id = "ref_first", amount = 1210, status = "canceled") {
  return {
    ...related,
    object: "refund",
    id,
    status: "succeeded",
    reason: "requested_by_customer",
    refund_amount: amount,
    refund_currency: "EUR",
    transaction: {
      ...transaction,
      status: "refunded",
      refunded_amount: amount,
    },
    subscription: {
      ...subscription,
      status,
      last_transaction_id: transaction.id,
    },
  };
}

export const dispute = {
  ...related,
  object: "dispute",
  id: "disp_first",
  amount: 1210,
  currency: "EUR",
  subscription,
  transaction: { ...transaction, status: "chargeback", refunded_amount: 1210 },
};

const start = paidAt + 1000;
export const activePeriod = {
  ...subscription,
  current_period_start_date: new Date(start).toISOString(),
};
export const canceledPeriod = {
  ...activePeriod,
  status: "canceled",
  canceled_at: new Date(start + 2000).toISOString(),
};
const period = {
  period_start: start,
  period_end: Date.parse(activePeriod.current_period_end_date),
};
export const paidPeriod = {
  ...paid(),
  ...activePeriod,
  last_transaction: { ...transaction, ...period },
};
export const refundedPeriod = {
  ...refund(),
  transaction: { ...refund().transaction, ...period },
  subscription: { ...refund().subscription, ...canceledPeriod },
};

const deliveries = [
  ["subscription.active", activePeriod, start],
  ["subscription.paid", paidPeriod, start + 1000],
  ["subscription.canceled", canceledPeriod, start + 2000],
  ["refund.created", refundedPeriod, start + 24000],
] as const;

function permutations<T>(items: readonly T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, i) =>
    permutations(items.filter((_, j) => i !== j)).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

export const deliveryOrders = ["fresh", "expired A"].flatMap((seed) =>
  permutations(deliveries).map((events) => ({
    seed,
    order: events.map(([type]) => type).join(" → "),
    events,
  })),
);
