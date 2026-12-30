import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

/** Creem sends related entities either expanded or as a bare id, depending on the event. */
const entityReferenceSchema = z.union([
  z.string(),
  z.object({ id: z.string() }).passthrough(),
]);

const transactionId = z
  .string()
  .max(255)
  .regex(/^tran_[a-zA-Z0-9_-]+$/);
const timestamp = z.number().int().nonnegative().max(8640000000000000);
const payment = z.object({
  id: transactionId,
  status: z.string().nullish(),
  created_at: timestamp.nullish(),
  period_start: timestamp.nullish(),
  period_end: timestamp.nullish(),
});

export function transactionDates(tx?: z.infer<typeof payment> | null) {
  return {
    created: tx?.created_at == null ? null : new Date(tx.created_at),
    periodStart: tx?.period_start == null ? null : new Date(tx.period_start),
    periodEnd: tx?.period_end == null ? null : new Date(tx.period_end),
  };
}

export const creemSubscriptionSchema = z
  .object({
    id: z.string().min(1),
    status: z.string().nullish(),
    product: entityReferenceSchema.nullish(),
    customer: entityReferenceSchema.nullish(),
    last_transaction: payment.nullish(),
    last_transaction_id: transactionId.nullish(),
    last_transaction_date: z.string().nullish(),
    current_period_start_date: z.string().nullish(),
    current_period_end_date: z.string().nullish(),
    metadata: z.record(z.unknown()).nullish(),
  })
  .passthrough();

const checkoutSchema = z
  .object({
    id: z.string().min(1),
    product: entityReferenceSchema.nullish(),
    customer: entityReferenceSchema.nullish(),
    order: z
      .object({
        transaction: transactionId.nullish(),
        customer: entityReferenceSchema.nullish(),
        created_at: z.string().nullish(),
      })
      .nullish(),
    subscription: creemSubscriptionSchema.nullish(),
    metadata: z.record(z.unknown()).nullish(),
  })
  .passthrough();

const eventSchema = z
  .object({
    id: z.string().min(1),
    eventType: z.string().min(1),
    // A manual resend gets a new envelope timestamp.
    created_at: timestamp.nullish(),
    object: z.unknown(),
  })
  .passthrough();

export type CreemEvent = z.infer<typeof eventSchema>;
export type CreemSubscription = z.infer<typeof creemSubscriptionSchema>;
export type CreemCheckout = z.infer<typeof checkoutSchema>;
type EntityReference = z.infer<typeof entityReferenceSchema>;

/** HMAC-SHA256 of the raw request body with the webhook secret, hex-encoded. */
export function isValidCreemSignature(
  rawBody: string,
  signature: string,
  secret: string,
): boolean {
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const received = Buffer.from(signature.trim(), "hex");
  // timingSafeEqual throws on a length mismatch, which a malformed header would cause.
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}

export function parseCreemEvent(rawBody: string): CreemEvent {
  return eventSchema.parse(JSON.parse(rawBody));
}

export function parseCreemSubscription(payload: unknown): CreemSubscription {
  return creemSubscriptionSchema.parse(payload);
}

export function parseCreemCheckout(payload: unknown): CreemCheckout {
  return checkoutSchema.parse(payload);
}

export function referenceId(
  reference: EntityReference | null | undefined,
): string | null {
  if (!reference) return null;
  return typeof reference === "string" ? reference : reference.id;
}

const cents = z.number().int().nonnegative().max(2147483647);
const currency = z
  .string()
  .regex(/^[A-Za-z]{3}$/)
  .toUpperCase();
const subscriptionId = z
  .string()
  .max(255)
  .regex(/^sub_[a-zA-Z0-9_-]+$/);
const adjustment = z.object({
  transaction: payment.extend({
    amount_paid: cents.nullish(),
    amount: cents.nullish(),
    currency: currency.nullish(),
    refunded_amount: cents.nullish(),
    subscription: subscriptionId.nullish(),
  }),
  subscription: z
    .object({
      id: subscriptionId,
      status: z.string().nullish(),
    })
    .nullish(),
  created_at: timestamp.nullish(),
});

const refund = adjustment.extend({
  object: z.literal("refund"),
  id: z
    .string()
    .max(255)
    .regex(/^ref_[a-zA-Z0-9_-]+$/),
  status: z.string(),
  refund_amount: cents,
  refund_currency: currency,
});

export const disputeId = z
  .string()
  .max(255)
  .regex(/^disp_[a-zA-Z0-9_-]+$/);
const dispute = adjustment.extend({
  object: z.literal("dispute"),
  id: disputeId,
  amount: cents,
  currency,
});

export function parseAdjustment(event: CreemEvent) {
  const data =
    event.eventType === "refund.created"
      ? refund.parse(event.object)
      : dispute.parse(event.object);
  const isRefund = data.object === "refund";
  if (isRefund && data.status !== "succeeded") return null;
  const tx = data.transaction;
  const { created, periodStart, periodEnd } = transactionDates(tx);
  const charged = tx.amount_paid ?? tx.amount;
  const unit = isRefund ? data.refund_currency : data.currency;
  const paid = unit === tx.currency && charged > 0 ? charged : null;
  // Persist full coverage even if earlier partial notifications never arrived.
  // A partial cumulative figure must never be added to individual refunds.
  const full = paid !== null && tx.refunded_amount >= paid;
  return {
    kind: data.object,
    objectId: data.id,
    transactionId: tx.id,
    subscriptionId: data.subscription?.id ?? tx.subscription ?? null,
    canceled: data.subscription?.status === "canceled",
    amount: isRefund
      ? full
        ? Math.max(paid, data.refund_amount)
        : data.refund_amount
      : data.amount,
    paid,
    currency: unit,
    createdAt: data.created_at == null ? null : new Date(data.created_at),
    paidAt: created ?? periodStart,
    periodStart,
    periodEnd,
  };
}
