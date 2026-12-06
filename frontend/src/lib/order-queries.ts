import type { QueryClient } from "@tanstack/react-query";

/**
 * Every query whose answer moves when an order is created, edited, confirmed, cancelled
 * or deleted: the order lists, all analytics figures, and the stock the orders reserve.
 * The API drops its own dashboard cache on each order write, but the client keeps its
 * copy as fresh for the whole staleTime unless these keys are invalidated.
 */
export const ORDER_DEPENDENT_QUERY_ROOTS = [
  ["orders"],
  ["dashboard"],
  ["totalRevenue"],
  ["totalTurnover"],
  ["dailyRevenue"],
  ["orderStatusSummary"],
  ["lowStockProducts"],
] as const;

export const invalidateOrderDependentQueries = async (
  queryClient: QueryClient,
): Promise<void> => {
  await Promise.all(
    ORDER_DEPENDENT_QUERY_ROOTS.map((queryKey) =>
      queryClient.invalidateQueries({ queryKey: [...queryKey] }),
    ),
  );
};
