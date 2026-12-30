import { EntityManager, FindOptionsWhere, Repository } from "typeorm";
import {
  notifyOps,
  OpsAlertsService,
} from "../../common/ops-alerts/ops-alerts.service";
import {
  BillingStatus,
  isBillingStatus,
  UserSubscription,
} from "../subscription/entities/user-subscription.entity";
import {
  CreemSubscription,
  referenceId,
  transactionDates,
} from "./creem.webhook";

type Payment = { transactionId: string | null; subscriptionId: string | null };
type Pointer = Partial<
  Pick<UserSubscription, "creem_transaction_id" | "creem_paid_at">
>;
type Subscriptions = Repository<UserSubscription>;

/** Events that only move the status; the plan stays until the hourly downgrade. */
export const STATUS_BY_EVENT: Readonly<Record<string, BillingStatus>> = {
  "subscription.scheduled_cancel": "scheduled_cancel",
  "subscription.canceled": "canceled",
  "subscription.paused": "paused",
  "subscription.past_due": "past_due",
  "subscription.unpaid": "past_due",
};

/** The provider status an event reports, or undefined when it reports none we know. */
function reportedStatus(eventType: string, data: CreemSubscription) {
  return (
    STATUS_BY_EVENT[eventType] ??
    (isBillingStatus(data.status) ? data.status : undefined)
  );
}

export function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Always acquire provider locks in this order, before locking a local row. */
export async function lockPayment(manager: EntityManager, payment: Payment) {
  for (const key of [payment.subscriptionId, payment.transactionId]) {
    if (key)
      await manager.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [key],
      );
  }
}

type PaymentDates = {
  paidAt: Date | null;
  periodStart: Date | null;
  periodEnd: Date | null;
};

type Reversal = PaymentDates & {
  transactionId: string;
  canceled: boolean;
};

/** A refund can precede the first event that identifies the local user. */
export async function findReversal(
  manager: EntityManager,
  payment: Payment,
): Promise<Reversal | undefined> {
  const [reversal] = await manager.query(
    `SELECT transaction_id AS "transactionId", max(transaction_paid_at) AS "paidAt",
            max(transaction_period_start) AS "periodStart",
            max(transaction_period_end) AS "periodEnd",
            bool_or(subscription_canceled) AS canceled
     FROM creem_adjustments
     WHERE transaction_id = $1 OR ($1 IS NULL AND subscription_id = $2)
     GROUP BY transaction_id, currency
     HAVING bool_or(resolved_lost_at IS NOT NULL)
       OR sum(amount) FILTER (WHERE kind = 'refund' AND amount_paid IS NOT NULL)
          >= max(amount_paid) FILTER (WHERE kind = 'refund')
     ORDER BY max(transaction_paid_at) DESC NULLS LAST
     LIMIT 1`,
    [payment.transactionId, payment.subscriptionId],
  );
  return reversal;
}

export type GrantContext = {
  eventType: string;
  eventAt: Date | null;
  localSubscriptionId?: string;
  alerts?: OpsAlertsService;
  /** A late payment of the row's own subscription: it keeps the stored status and paid plan. */
  late?: boolean;
  /** A late payment on a row not linked to its subscription: access ends with its period. */
  lateUnlinked?: boolean;
};

function paymentOf(data: CreemSubscription, eventType: string) {
  const tx = data.last_transaction;
  const dates = transactionDates(tx);
  const currentStart = toDate(data.current_period_start_date);
  return {
    transactionId: tx?.id ?? data.last_transaction_id ?? null,
    subscriptionId: data.id,
    paid:
      eventType === "checkout.completed" ||
      eventType === "subscription.paid" ||
      tx?.status === "paid",
    ...dates,
    paidAt:
      dates.created ??
      dates.periodStart ??
      toDate(data.last_transaction_date) ??
      currentStart,
    currentStart,
    currentEnd: toDate(data.current_period_end_date),
    // A transaction timestamp supersedes the earlier checkout order time.
    transactionTime:
      eventType !== "checkout.completed" && tx?.created_at != null,
  };
}

type Incoming = ReturnType<typeof paymentOf>;
const THREE_DAYS = 3 * 24 * 60 * 60 * 1000;

/** Grants and reversals compete on provider payment time, never delivery time. */
export function isCurrentPayment(
  row: UserSubscription,
  payment: Payment & PaymentDates,
  // Adjustments without period fields have only the transaction creation time.
  createdAt = payment.paidAt,
) {
  const { transactionId, subscriptionId, paidAt, periodStart, periodEnd } =
    payment;
  if (row.creem_transaction_id) {
    if (transactionId === row.creem_transaction_id) return true;
    return !!paidAt && (!row.creem_paid_at || paidAt > row.creem_paid_at);
  }
  // Without a pointer this column holds the linked subscription's period start.
  const currentStart = row.creem_paid_at;
  if (!currentStart) {
    const currentEnd = row.current_period_end;
    return (
      !periodEnd ||
      !currentEnd ||
      currentEnd.getTime() - periodEnd.getTime() <= THREE_DAYS
    );
  }
  if (subscriptionId !== row.creem_subscription_id)
    return !paidAt || paidAt >= currentStart;
  if (periodEnd) return periodEnd > currentStart;
  if (periodStart) return true;
  return (
    !createdAt || currentStart.getTime() - createdAt.getTime() <= THREE_DAYS
  );
}

function staleEvent(
  row: UserSubscription,
  payment: Incoming,
  context: GrantContext,
) {
  if (!row.creem_event_at) return false;
  // After a pointerless cron downgrade, resending the expired subscription
  // cannot reactivate it, even with a fresh envelope.
  if (
    !row.creem_subscription_id &&
    !row.creem_transaction_id &&
    payment.currentEnd &&
    payment.currentEnd.getTime() <= Date.now()
  )
    return true;
  if (!context.eventAt || context.eventAt >= row.creem_event_at) return false;
  // A manual resend of A may have a newer envelope than B's first delivery.
  if (
    payment.paid &&
    payment.transactionId &&
    payment.transactionId !== row.creem_transaction_id
  ) {
    const same = row.creem_subscription_id === payment.subscriptionId;
    // A late payment of another subscription grants only a period still running.
    if (!same && !(payment.currentEnd && payment.currentEnd > new Date()))
      return true;
    context.eventAt = row.creem_event_at;
    context.late = same;
    context.lateUnlinked = !same;
    return false;
  }
  return true;
}

async function guard(
  manager: EntityManager,
  row: UserSubscription,
  payment: Incoming,
): Promise<{ pointer?: Pointer; reversal?: Reversal }> {
  const { transactionId, subscriptionId, paid, paidAt } = payment;
  const current = row.creem_transaction_id ?? null;
  const changed = transactionId && transactionId !== current;
  const reversal = await findReversal(manager, {
    transactionId: transactionId ?? current,
    subscriptionId,
  });
  if (reversal) return { reversal };
  if (
    (changed || (!current && paid)) &&
    !isCurrentPayment(row, payment, payment.created)
  )
    return {};

  if (
    changed &&
    current &&
    !paid &&
    (await findReversal(manager, { transactionId: current, subscriptionId }))
  )
    return {};
  if (await blockedBySubscription(manager, row, payment)) return {};
  if (!transactionId || !paid) {
    const start = payment.currentStart;
    if (row.creem_subscription_id !== subscriptionId)
      return {
        pointer: start || row.creem_paid_at ? { creem_paid_at: start } : {},
      };
    if (!current && start && (!row.creem_paid_at || start > row.creem_paid_at))
      return { pointer: { creem_paid_at: start } };
    return { pointer: {} };
  }
  return {
    pointer: {
      creem_transaction_id: transactionId,
      creem_paid_at:
        !changed && row.creem_paid_at && !payment.transactionTime
          ? row.creem_paid_at
          : paidAt,
    },
  };
}

/** Check early reversals when the local pointer cannot identify this subscription. */
async function blockedBySubscription(
  manager: EntityManager,
  row: UserSubscription,
  payment: Incoming,
) {
  const { transactionId, subscriptionId, paid, paidAt } = payment;
  if (
    row.creem_transaction_id
      ? row.creem_subscription_id === subscriptionId
      : !transactionId
  )
    return false;
  const previous = await findReversal(manager, {
    transactionId: null,
    subscriptionId,
  });
  if (!previous) return false;
  if (!transactionId || !paid || !paidAt) return true;
  return previous.paidAt && paidAt <= previous.paidAt;
}

export async function withPaymentGuard(
  repo: Subscriptions,
  context: GrantContext,
  data: CreemSubscription,
  where: FindOptionsWhere<UserSubscription>,
  apply: (
    repo: Subscriptions,
    row: UserSubscription,
    pointer: Pointer,
  ) => Promise<void>,
  missing?: () => void,
): Promise<void> {
  const payment = paymentOf(data, context.eventType);
  const reviewId = await repo.manager.transaction(async (manager) => {
    const locked = manager.getRepository(UserSubscription);
    // Only a hint for lock selection. Decide from the FOR UPDATE read below.
    const transactionId =
      payment.transactionId ??
      (await locked.findOneBy(where))?.creem_transaction_id;
    await lockPayment(manager, { subscriptionId: data.id, transactionId });
    const row = await locked.findOne({
      where,
      lock: { mode: "pessimistic_write" },
    });
    if (!row) return missing?.();
    context.localSubscriptionId = row.id;
    if (staleEvent(row, payment, context)) return;
    const { pointer, reversal } = await guard(manager, row, payment);
    if (pointer) {
      await apply(locked, row, pointer);
      // Nothing newer confirms this subscription is still billed.
      return context.lateUnlinked ? row.id : undefined;
    }
    if (reversal)
      await syncReversedBilling(locked, row, context, data, reversal, payment);
    if (payment.paid && !payment.paidAt) return row.id;
  });
  if (reviewId)
    notifyOps(context.alerts, {
      category: "creem_payment_review",
      id: reviewId,
    });
}

/**
 * A pause or cancellation can arrive before the payment that links the row. It is stored on
 * the user's free, unlinked row (no plan, no payment pointer, no period), so a payment
 * delivered after it counts as late and leaves the row ending. A newer stored event wins.
 */
export async function linkEndingStatus(
  repo: Subscriptions,
  context: GrantContext,
  data: CreemSubscription,
  status: BillingStatus,
  userId: string,
): Promise<void> {
  await repo.manager.transaction(async (manager) => {
    await lockPayment(manager, {
      subscriptionId: data.id,
      transactionId: null,
    });
    const locked = manager.getRepository(UserSubscription);
    const row = await locked.findOne({
      where: { user_id: userId },
      lock: { mode: "pessimistic_write" },
    });
    if (!row || row.creem_subscription_id || row.plan !== "free") return;
    const { eventAt } = context;
    if (row.creem_event_at && !(eventAt && eventAt > row.creem_event_at))
      return;
    context.localSubscriptionId = row.id;
    await locked.update(row.id, {
      creem_subscription_id: data.id,
      creem_customer_id: referenceId(data.customer),
      creem_status: status,
      ...(eventAt && { creem_event_at: eventAt }),
    });
  });
}

/** A reversal keeps the provider status: a paused subscription stays paused. */
function retainedStatus(status: string | null | undefined): BillingStatus {
  return isBillingStatus(status) && status !== "canceled" ? status : "active";
}

/** Apply the same reversal whether the adjustment or the grant arrived first. */
export async function reversePayment(
  locked: Subscriptions,
  row: UserSubscription | null,
  payment: Payment & Reversal,
  data?: CreemSubscription,
): Promise<boolean> {
  const { transactionId, subscriptionId, paidAt, canceled } = payment;
  if (!row) return !!subscriptionId && !canceled;
  if (
    row.creem_subscription_id &&
    subscriptionId &&
    row.creem_subscription_id !== subscriptionId
  )
    return false;
  if (!isCurrentPayment(row, payment)) return false;
  const same = row.creem_transaction_id === transactionId;
  const unlink = canceled || row.creem_status === "canceled";
  if (same && row.plan === "free" && !unlink) return false;
  const link = row.creem_subscription_id ?? data?.id;
  await locked.update(row.id, {
    plan: "free",
    current_period_end: null,
    creem_transaction_id: transactionId,
    creem_paid_at: paidAt ?? (same ? row.creem_paid_at : null),
    creem_status:
      unlink || !link ? null : retainedStatus(row.creem_status ?? data?.status),
    ...(unlink && { creem_subscription_id: null, creem_customer_id: null }),
    ...(!unlink &&
      data && {
        creem_subscription_id: link,
        creem_customer_id: referenceId(data.customer) ?? row.creem_customer_id,
      }),
  });
  return !unlink && !!link;
}

async function syncReversedBilling(
  locked: Subscriptions,
  row: UserSubscription,
  context: GrantContext,
  data: CreemSubscription,
  reversal: Reversal,
  payment: Incoming,
) {
  const canceled =
    reversal.canceled ||
    data.status === "canceled" ||
    context.eventType === "subscription.canceled";
  if (row.creem_transaction_id === reversal.transactionId) {
    if (row.plan === "free" && row.creem_subscription_id === data.id)
      await updateRetainedLink(locked, row, context, data, canceled);
    return;
  }
  await reversePayment(
    locked,
    row,
    {
      ...reversal,
      subscriptionId: data.id,
      paidAt:
        reversal.paidAt ?? (payment.transactionId ? payment.paidAt : null),
      periodStart: reversal.periodStart ?? payment.periodStart,
      periodEnd: reversal.periodEnd ?? payment.periodEnd,
      canceled,
    },
    data,
  );
}

/**
 * A reversed payment's link stays free but follows the provider: a newer event stores its
 * status and time (paused, resumed, scheduled to cancel), so an older payment delivered
 * later is treated as late and cannot grant a non-ending row. A late payment moves nothing.
 */
async function updateRetainedLink(
  locked: Subscriptions,
  row: UserSubscription,
  context: GrantContext,
  data: CreemSubscription,
  canceled: boolean,
) {
  const newer = !context.late && !context.lateUnlinked;
  const eventAt =
    newer &&
    context.eventAt &&
    (!row.creem_event_at || context.eventAt > row.creem_event_at)
      ? { creem_event_at: context.eventAt }
      : {};
  if (canceled) {
    await locked.update(row.id, {
      creem_status: null,
      creem_subscription_id: null,
      creem_customer_id: null,
      ...eventAt,
    });
    return;
  }
  const status = newer && reportedStatus(context.eventType, data);
  const customer = referenceId(data.customer);
  const changes = {
    ...eventAt,
    ...(status && status !== row.creem_status && { creem_status: status }),
    ...(!row.creem_customer_id && customer && { creem_customer_id: customer }),
  };
  if (Object.keys(changes).length) await locked.update(row.id, changes);
}
