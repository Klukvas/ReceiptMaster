import { ordersApi } from "../../lib/api";
import type { DraftOrderAttempt } from "./onboarding-entities";

/**
 * The draft an old unanswered create may have produced: the only draft with exactly the
 * attempt's client and single line. None or several means the person has to check.
 */
export async function findDraftOrder({
  body,
}: DraftOrderAttempt): Promise<string | undefined> {
  const [line] = body.items;
  const { data } = await ordersApi.getAll({
    status: "draft",
    productId: line.productId,
    limit: 50,
  });
  const matches = data.data.filter(
    (order) =>
      order.recipient_id === body.recipientId &&
      order.items.length === 1 &&
      order.items[0].product_id === line.productId &&
      order.items[0].qty === line.qty,
  );
  // A full page may hide more candidates.
  return matches.length === 1 && data.total <= data.data.length
    ? matches[0].id
    : undefined;
}
