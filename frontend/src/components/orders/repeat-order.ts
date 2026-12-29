import type { Order } from "../../lib/api";
import type { ActPeriod } from "../../services/OrderService";

/** Where the plans are; a locked document's trial or upgrade link goes there. */
export const SUBSCRIPTION_TAB_PATH = "/settings?tab=subscription";
/** The cheapest plan with acts (stored as "pro", sold as Start), named by the upgrade link. */
export const UPGRADE_PLAN = "pro" as const;

/** One product the repeat needs more of than is in stock. */
export type StockShortfall = {
  productId: string;
  name: string;
  available: number;
  missing: number;
};

type RepeatLine = Pick<Order["items"][number], "product_id" | "product_name" | "qty"> & { kind?: "goods" | "service" };

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The whole calendar month before `today` (YYYY-MM-DD in the document time zone), as the act
 * period of a monthly repeat: made on 1 February, it bills January.
 */
export function previousMonthOf(today: string): ActPeriod {
  const [year, month] = today.split("-").map(Number);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? 12 : month - 1;
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(Date.UTC(previousYear, previousMonth, 0)).getUTCDate();
  const prefix = `${previousYear}-${pad(previousMonth)}`;
  return { from: `${prefix}-01`, to: `${prefix}-${pad(lastDay)}` };
}

/**
 * Products whose stock cannot cover the repeat and exactly how many units are missing, the
 * same sum the server tops up. A product without a known stock (still loading, deleted) is left out.
 */
export function stockShortfalls(
  lines: readonly RepeatLine[],
  stockById: ReadonlyMap<string, number>,
): StockShortfall[] {
  const needed = lines.filter((line) => line.kind !== "service").reduce(
    (totals, line) =>
      new Map(totals).set(line.product_id, {
        name: totals.get(line.product_id)?.name ?? line.product_name,
        qty: (totals.get(line.product_id)?.qty ?? 0) + line.qty,
      }),
    new Map<string, { name: string; qty: number }>(),
  );
  return [...needed].flatMap(([productId, { name, qty }]) => {
    const available = stockById.get(productId);
    if (available === undefined || available >= qty) return [];
    return [{ productId, name, available, missing: qty - available }];
  });
}

/** The newest order that is not cancelled: cancelling says the sale did not happen. */
export function newestRepeatable(orders: readonly Order[]): Order | undefined {
  return orders.find((order) => order.status !== "cancelled");
}
