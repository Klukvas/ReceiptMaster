import type { Order } from "../../lib/api";
import { createTargets } from "../../lib/document-types";
import { isService, isServiceOrder } from "../products/item-kind";

export function orderTargets(order: Order) {
  const goods = (order.items ?? []).filter((line) => !isService(line));
  return createTargets({ ...order, items: goods }).filter(
    (type) => type !== "waybill" || !isServiceOrder(order),
  );
}
