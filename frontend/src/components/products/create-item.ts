import { api, type Product } from "../../lib/api";
import type { serviceFields } from "./product-update";

// The read model includes fields that are optional or forbidden on creation.
type CreateItem =
  | Omit<Product, "id" | "created_at" | "updated_at" | "kind">
  | ReturnType<typeof serviceFields>;

export function createItem(body: CreateItem, key: string) {
  return api.post<Product>("/products", body, {
    headers: { "Idempotency-Key": key },
  });
}
