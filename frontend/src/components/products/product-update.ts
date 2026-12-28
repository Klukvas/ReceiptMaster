import { isService, type ItemKind } from "./item-kind";
import {
  amountToCents,
  type Product,
  type UpdateProductRequest,
} from "../../lib/api";

export type ProductFormValues = {
  readonly name: string;
  readonly purchase_price_cents: string;
  readonly sale_price_cents: string;
  readonly quantity: string;
  readonly currency: string;
  readonly supplier_id: string;
};

/** The typed form as API fields. */
export const toProductFields = (values: ProductFormValues) => ({
  name: values.name.trim(),
  purchase_price_cents: amountToCents(values.purchase_price_cents),
  sale_price_cents: amountToCents(values.sale_price_cents),
  quantity: parseInt(values.quantity, 10),
  currency: values.currency as Product["currency"],
  supplier_id: values.supplier_id || null,
});

export function serviceFields(name: string, price: string) {
  return {
    name: name.trim(),
    sale_price_cents: amountToCents(price),
    currency: "UAH" as const,
    kind: "service" as const,
  };
}

export const createProductFields = (
  values: ProductFormValues,
  kind: ItemKind,
) =>
  kind === "service"
    ? serviceFields(values.name, values.sale_price_cents)
    : toProductFields(values);

export function serviceUpdate(
  original: Product,
  name: string,
  price: string,
  retryFields: readonly string[] = [],
) {
  const next = serviceFields(name, price);
  return {
    ...((retryFields.includes("name") || next.name !== original.name) && {
      name: next.name,
    }),
    ...((retryFields.includes("sale_price_cents") ||
      next.sale_price_cents !== original.sale_price_cents) && {
      sale_price_cents: next.sale_price_cents,
    }),
  };
}

/**
 * Only changed fields and those from an unanswered PATCH are sent, so a rename
 * never carries a stock value. A changed quantity carries the stock it replaces
 * (`quantityBaseline`) as expectedQuantity; the server refuses it if stock moved.
 */
export const buildProductUpdate = (
  original: Product,
  values: ProductFormValues,
  quantityBaseline: number,
  retryFields: readonly string[] = [],
): UpdateProductRequest => {
  if (isService(original))
    return serviceUpdate(
      original,
      values.name,
      values.sale_price_cents,
      retryFields,
    );
  const next = toProductFields(values);
  const changed = (field: keyof typeof next) =>
    retryFields.includes(field) || next[field] !== (original[field] ?? null);
  const changes = {
    ...(changed("name") ? { name: next.name } : {}),
    ...(changed("purchase_price_cents")
      ? { purchase_price_cents: next.purchase_price_cents }
      : {}),
    ...(changed("sale_price_cents")
      ? { sale_price_cents: next.sale_price_cents }
      : {}),
    ...(changed("currency") ? { currency: next.currency } : {}),
    ...(changed("supplier_id")
      ? { supplier_id: next.supplier_id }
      : {}),
  };
  return retryFields.includes("quantity") || next.quantity !== quantityBaseline
    ? {
        ...changes,
        quantity: next.quantity,
        expectedQuantity: quantityBaseline,
      }
    : changes;
};
