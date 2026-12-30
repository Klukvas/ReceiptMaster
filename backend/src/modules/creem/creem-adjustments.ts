import { Logger } from "@nestjs/common";
import { EntityManager } from "typeorm";
import {
  notifyOps,
  OpsAlertsService,
} from "../../common/ops-alerts/ops-alerts.service";
import { UserSubscription } from "../subscription/entities/user-subscription.entity";
import { CreemEvent, parseAdjustment } from "./creem.webhook";
import {
  findReversal,
  isCurrentPayment,
  lockPayment,
  reversePayment,
} from "./creem-payments";

type Adjustment = NonNullable<ReturnType<typeof parseAdjustment>>;
type Payment = Pick<Adjustment, "transactionId" | "subscriptionId">;
type Alert = {
  category: "creem_dispute" | "creem_cancel_billing" | "creem_refund_review";
  id: string;
};

async function findSubscription(manager: EntityManager, payment: Payment) {
  const { transactionId, subscriptionId } = payment;
  const repo = manager.getRepository(UserSubscription);
  const lock = { mode: "pessimistic_write" } as const;
  const current = await repo.findOne({
    where: { creem_transaction_id: transactionId },
    lock,
  });
  if (current || !subscriptionId) return current;
  return repo.findOne({
    where: { creem_subscription_id: subscriptionId },
    lock,
  });
}

async function insertAdjustment(
  manager: EntityManager,
  data: Adjustment,
  row: UserSubscription | null,
) {
  const rows = await manager.query(
    `INSERT INTO creem_adjustments
       (kind, provider_object_id, transaction_id, subscription_id, user_subscription_id,
        amount, amount_paid, currency, provider_created_at, subscription_canceled, transaction_paid_at,
        transaction_period_start, transaction_period_end)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (kind, provider_object_id) DO NOTHING RETURNING id`,
    [
      data.kind,
      data.objectId,
      data.transactionId,
      data.subscriptionId,
      row?.id ?? null,
      data.amount,
      data.paid,
      data.currency,
      data.createdAt,
      data.canceled,
      data.paidAt,
      data.periodStart,
      data.periodEnd,
    ],
  );
  return rows[0]?.id as string | undefined;
}

async function record(
  manager: EntityManager,
  data: Adjustment,
): Promise<Alert | undefined> {
  await lockPayment(manager, data);
  const row = await findSubscription(manager, data);
  const id = await insertAdjustment(manager, data, row);
  if (!id) return;
  if (data.kind === "dispute") return { category: "creem_dispute", id };
  if (data.paid === null) return { category: "creem_refund_review", id };
  const reversal = await findReversal(manager, data);
  if (!reversal) {
    // A partial refund can identify a renewal before its paid event, too.
    if (
      row &&
      data.paidAt &&
      row.creem_transaction_id !== data.transactionId &&
      isCurrentPayment(row, data)
    ) {
      await manager.getRepository(UserSubscription).update(row.id, {
        creem_transaction_id: data.transactionId,
        creem_paid_at: data.paidAt,
      });
    }
    Logger.log(`Partial refund recorded for adjustment ${id}`, "Creem");
    return;
  }
  const cancel = await reversePayment(
    manager.getRepository(UserSubscription),
    row,
    {
      ...data,
      canceled: reversal.canceled ?? data.canceled,
      paidAt: reversal.paidAt ?? data.paidAt,
      periodStart: reversal.periodStart ?? data.periodStart,
      periodEnd: reversal.periodEnd ?? data.periodEnd,
    },
  );
  if (cancel) {
    return { category: "creem_cancel_billing", id };
  }
}

export async function handleAdjustment(
  manager: EntityManager,
  event: CreemEvent,
  alerts?: OpsAlertsService,
) {
  const adjustment = parseAdjustment(event);
  if (!adjustment) return;
  const alert = await manager.transaction((tx) => record(tx, adjustment));
  if (alert) notifyOps(alerts, alert);
}

export async function resolveLostDispute(
  manager: EntityManager,
  disputeId: string,
  alerts?: OpsAlertsService,
) {
  const result = await manager.transaction(async (tx) => {
    const [payment] = await tx.query(
      `SELECT id, transaction_id AS "transactionId", subscription_id AS "subscriptionId",
              transaction_paid_at AS "paidAt", subscription_canceled AS canceled,
              transaction_period_start AS "periodStart", transaction_period_end AS "periodEnd"
       FROM creem_adjustments WHERE kind = 'dispute' AND provider_object_id = $1`,
      [disputeId],
    );
    if (!payment) throw new Error("Dispute not found");
    await lockPayment(tx, payment);
    const row = await findSubscription(tx, payment);
    const [, count] = await tx.query(
      `UPDATE creem_adjustments SET resolved_lost_at = now()
       WHERE id = $1 AND resolved_lost_at IS NULL`,
      [payment.id],
    );
    if (!count) return { changed: false, alertId: null };
    const cancel = await reversePayment(
      tx.getRepository(UserSubscription),
      row,
      payment,
    );
    return { changed: true, alertId: cancel ? payment.id : null };
  });
  if (result.alertId)
    notifyOps(alerts, { category: "creem_cancel_billing", id: result.alertId });
  return result.changed;
}
