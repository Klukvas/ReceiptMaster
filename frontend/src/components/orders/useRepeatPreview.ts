import { useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { productsApi, type Order } from "../../lib/api";
import { httpStatusOf } from "../../lib/api-errors";
import { documentToday } from "../../lib/document-clock";
import {
  retentionFindingFor,
  type RetentionFinding,
} from "../../lib/document-retention";
import { documentConfigQuery } from "../../hooks/useDocumentDraft";
import { useIssuePlan, type RunWithPlan } from "./useIssuePlan";
import type { ActPeriod } from "../../services/OrderService";
import {
  previousMonthOf,
  stockShortfalls,
  type StockShortfall,
} from "./repeat-order";

/** The documents a repeat issues after the copy, in this order. */
export const REPEAT_DOCUMENTS = ["invoice", "act"] as const;
export type RepeatDocument = (typeof REPEAT_DOCUMENTS)[number];

export type RepeatPreview = {
  isLoading: boolean;
  planLoading: boolean;
  planUnavailable: boolean;
  isPlanCurrent: () => boolean;
  runWithPlan: RunWithPlan;
  retryPlan: () => void;
  /** Stock on hand per product id; a deleted product has none. */
  stockById: ReadonlyMap<string, number>;
  /** Products of the source that no longer exist: the server answers 404, so repeating is blocked. */
  deletedProductIds: ReadonlySet<string>;
  shortfalls: StockShortfall[];
  /** Whether the plan includes each document; a locked one is shown with the trial offer instead. */
  isAllowed: Readonly<Record<RepeatDocument, boolean>>;
  /** What issuing each allowed document would push out under the plan's retention cap. */
  retention: Readonly<Partial<Record<RepeatDocument, RetentionFinding>>>;
  /** The previous month in the document time zone, the act period's default. */
  suggestedPeriod: ActPeriod | undefined;
};

/** One product's stock: its quantity, or null when the product was deleted (404). */
const productStockQuery = (productId: string) => ({
  queryKey: ["products", "repeat-stock", productId],
  queryFn: async (): Promise<number | null> => {
    try {
      return (await productsApi.getById(productId)).data.quantity;
    } catch (error) {
      if (httpStatusOf(error) === 404) return null;
      throw error;
    }
  },
  staleTime: 0,
});

/**
 * Everything the repeat dialog shows before the user commits: stock per line (from the
 * product endpoint, no extra API), which documents the plan allows, what the retention cap
 * would replace, and the suggested act period.
 */
export function useRepeatPreview(order: Order, isOpen: boolean): RepeatPreview {
  const productIds = useMemo(
    () => [...new Set(order.items.map((item) => item.product_id))],
    [order.items],
  );
  const stock = useQueries({
    queries: productIds.map((productId) => ({
      ...productStockQuery(productId),
      enabled: isOpen,
    })),
  });
  const plan = useIssuePlan({ enabled: isOpen, refresh: true });
  const isAllowed = plan.allowed;
  const retentionQuery = useQuery({
    queryKey: [
      "receipts",
      "retention",
      "repeat",
      isAllowed.invoice,
      isAllowed.act,
    ],
    queryFn: async () => {
      const allowed = REPEAT_DOCUMENTS.filter((type) => isAllowed[type]);
      const findings = await Promise.all(
        allowed.map((type) => retentionFindingFor(type)),
      );
      return Object.fromEntries(
        allowed.flatMap((type, index) =>
          findings[index] ? [[type, findings[index]]] : [],
        ),
      ) as Partial<Record<RepeatDocument, RetentionFinding>>;
    },
    enabled: isOpen && plan.resolved,
    staleTime: 0,
  });
  const config = useQuery({ ...documentConfigQuery, enabled: isOpen });

  const stockById = new Map(
    productIds.flatMap((productId, index) => {
      const quantity = stock[index]?.data;
      return typeof quantity === "number"
        ? [[productId, quantity] as const]
        : [];
    }),
  );
  const deletedProductIds = new Set(
    productIds.filter((_, index) => stock[index]?.data === null),
  );
  const timeZone = config.data?.config.formatting.timeZone;

  return {
    planLoading: plan.isLoading,
    isPlanCurrent: plan.isCurrent,
    runWithPlan: plan.runWithPlan,
    planUnavailable: !plan.isLoading && !plan.resolved,
    retryPlan: plan.retry,
    isLoading:
      stock.some((query) => query.isFetching) ||
      plan.isLoading ||
      retentionQuery.isLoading ||
      config.isLoading,
    stockById,
    deletedProductIds,
    shortfalls: stockShortfalls(order.items, stockById),
    isAllowed,
    retention: retentionQuery.data ?? {},
    suggestedPeriod: config.isLoading
      ? undefined
      : previousMonthOf(documentToday(timeZone)),
  };
}
