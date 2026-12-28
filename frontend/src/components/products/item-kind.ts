import type { Order } from "../../lib/api";

export type ItemKind = "goods" | "service";

// Legacy products and order snapshots predate the kind field.
export const isService = (item: object) =>
  "kind" in item && item.kind === "service";

export const isServiceOrder = (order: Pick<Order, "items">) =>
  order.items?.length > 0 && order.items.every(isService);
