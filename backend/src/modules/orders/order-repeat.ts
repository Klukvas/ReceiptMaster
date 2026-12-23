import { CreateOrderDto } from "./dto/create-order.dto";

/** What a repeat copies from each line of the source order. */
export type RepeatSourceLine = Readonly<{
  product_id: string;
  qty: number;
  unit_price_cents: number;
}>;

export type RepeatSourceOrder = Readonly<{
  recipient_id: string;
  items: readonly RepeatSourceLine[];
}>;

export type StockLevel = Readonly<{ id: string; quantity: number }>;

export type StockShortfall = Readonly<{
  productId: string;
  needed: number;
  available: number;
  missing: number;
}>;

/** An act period as the act details take it: calendar dates, both ends included. */
export type ActPeriod = Readonly<{ from: string; to: string }>;

/**
 * The create payload of a repeat: the same recipient, products and quantities, and each
 * line's own unit price (not the product's current price), so this month's copy bills
 * what last month's order billed. Number, dates, costs and status come from `create()`.
 */
export function buildRepeatPayload(source: RepeatSourceOrder): CreateOrderDto {
  return {
    recipientId: source.recipient_id,
    items: source.items.map((line) => ({
      productId: line.product_id,
      qty: line.qty,
      unitPriceCents: line.unit_price_cents,
    })),
  };
}

/** Units each product needs across the lines (a product could appear on several). */
export function neededPerProduct(
  lines: readonly RepeatSourceLine[],
): ReadonlyMap<string, number> {
  return lines.reduce(
    (totals, line) =>
      new Map(totals).set(
        line.product_id,
        (totals.get(line.product_id) ?? 0) + line.qty,
      ),
    new Map<string, number>(),
  );
}

/**
 * Products whose stock cannot cover the repeat, with exactly how many units are missing.
 * A product absent from `stock` (deleted) is skipped: `create()` answers its 404.
 */
export function stockShortfalls(
  lines: readonly RepeatSourceLine[],
  stock: readonly StockLevel[],
): StockShortfall[] {
  const available = new Map(stock.map((level) => [level.id, level.quantity]));
  return [...neededPerProduct(lines)]
    .filter(([productId]) => available.has(productId))
    .map(([productId, needed]) => {
      const onHand = available.get(productId) ?? 0;
      return {
        productId,
        needed,
        available: onHand,
        missing: Math.max(0, needed - onHand),
      };
    })
    .filter((shortfall) => shortfall.missing > 0)
    .sort((a, b) => a.productId.localeCompare(b.productId));
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Year and month (1–12) of `now` on the calendar of `timeZone`. */
function calendarMonth(
  now: Date,
  timeZone: string,
): { year: number; month: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
  }).formatToParts(now);
  const part = (type: "year" | "month") =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return { year: part("year"), month: part("month") };
}

/**
 * The previous calendar month in the account's document time zone: a repeat made on
 * 1 February in Kyiv bills January even while UTC is still on 31 January.
 */
export function previousMonthPeriod(now: Date, timeZone: string): ActPeriod {
  const { year, month } = calendarMonth(now, timeZone);
  const previousYear = month === 1 ? year - 1 : year;
  const previousMonth = month === 1 ? 12 : month - 1;
  // Day 0 of the next month is the last day of this one.
  const lastDay = new Date(
    Date.UTC(previousYear, previousMonth, 0),
  ).getUTCDate();
  const prefix = `${previousYear}-${pad(previousMonth)}`;
  return { from: `${prefix}-01`, to: `${prefix}-${pad(lastDay)}` };
}
