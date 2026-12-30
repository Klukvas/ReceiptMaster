// One Creem subscription with a first payment and a renewal, shaped like
// https://docs.creem.io/code/webhooks, with synthetic identifiers.
import { userId } from "./creem-events";

export const MINUTE = 60_000;
export const DAY = 86_400_000;

/** The renewal's period is still running when the deliveries arrive. */
const firstAt = Date.now() - 31 * DAY;
export const renewAt = firstAt + 30 * DAY;
export const renewEnd = renewAt + 30 * DAY;
export const statusAt = renewAt + 10 * MINUTE;

export type EndStatus = "canceled" | "paused";
export type Delivery = {
  name: string;
  type: string;
  object: unknown;
  at: number;
};

const payments = {
  first: { id: "tran_first", start: firstAt, end: renewAt },
  renewal: { id: "tran_renewal", start: renewAt, end: renewEnd },
} as const;
export type PaymentName = keyof typeof payments;

const subscription = {
  id: "sub_timeline",
  object: "subscription",
  product: { id: "prod_pro" },
  customer: { object: "customer", id: "cust_timeline" },
  metadata: { userId },
};

function transaction(name: PaymentName) {
  const { id, start, end } = payments[name];
  return {
    id,
    object: "transaction",
    amount: 1000,
    amount_paid: 1210,
    currency: "EUR",
    status: "paid",
    refunded_amount: null,
    subscription: subscription.id,
    created_at: start,
    period_start: start,
    period_end: end,
  };
}

export function state(status: string, name: PaymentName | null) {
  const period = payments[name ?? "renewal"];
  return {
    ...subscription,
    status,
    current_period_start_date: new Date(period.start).toISOString(),
    current_period_end_date: new Date(period.end).toISOString(),
    ...(name && {
      last_transaction_id: payments[name].id,
      last_transaction: transaction(name),
      last_transaction_date: new Date(period.start).toISOString(),
    }),
  };
}

export const payment = (name: PaymentName): Delivery => ({
  name: `paid ${name}`,
  type: "subscription.paid",
  object: state("active", name),
  at: payments[name].start + 1000,
});

export const statusChange = (
  status: string,
  at: number,
  name: PaymentName | null = "renewal",
): Delivery => ({
  name: status,
  type: `subscription.${status}`,
  object: state(status, name),
  at,
});

export function fullRefund(
  name: PaymentName,
  at: number,
  subscriptionStatus: string,
): Delivery {
  return {
    name: `refund ${name}`,
    type: "refund.created",
    at,
    object: {
      object: "refund",
      id: `ref_${name}`,
      status: "succeeded",
      reason: "requested_by_customer",
      refund_amount: 1210,
      refund_currency: "EUR",
      transaction: {
        ...transaction(name),
        status: "refunded",
        refunded_amount: 1210,
      },
      subscription: {
        id: subscription.id,
        status: subscriptionStatus,
        last_transaction_id: payments.renewal.id,
      },
      created_at: at,
    },
  };
}

export type Family = {
  status: EndStatus;
  refunded: PaymentName;
  refundAfterStatus: boolean;
  statusCarries: PaymentName | null;
};

const product = <T>(lists: T[][]): T[][] =>
  lists.reduce<T[][]>(
    (acc, list) => acc.flatMap((prefix) => list.map((x) => [...prefix, x])),
    [[]],
  );

export const families: Family[] = product<unknown>([
  ["canceled", "paused"],
  ["first", "renewal"],
  [false, true],
  ["renewal", null],
]).map(([status, refunded, refundAfterStatus, statusCarries]) => ({
  status: status as EndStatus,
  refunded: refunded as PaymentName,
  refundAfterStatus: refundAfterStatus as boolean,
  statusCarries: statusCarries as PaymentName | null,
}));

export const familyName = (f: Family) =>
  `${f.status}, ${f.refunded} refunded ${f.refundAfterStatus ? "after" : "before"} it, status event carries ${f.statusCarries ?? "no payment"}`;

/** Every delivery's provider time; the end status is the newest. */
export function deliveriesOf(family: Family): Delivery[] {
  const refundAt = family.refundAfterStatus
    ? statusAt + 5 * MINUTE
    : statusAt - 5 * MINUTE;
  return [
    payment("first"),
    payment("renewal"),
    statusChange(family.status, statusAt, family.statusCarries),
    fullRefund(
      family.refunded,
      refundAt,
      family.refundAfterStatus ? family.status : "active",
    ),
  ];
}

export function permutations<T>(items: readonly T[]): T[][] {
  if (!items.length) return [[]];
  return items.flatMap((item, i) =>
    permutations(items.filter((_, j) => i !== j)).map((rest) => [
      item,
      ...rest,
    ]),
  );
}
