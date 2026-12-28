import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import type { useOrders } from "../../hooks/useOrders";
import { useTranslation } from "../../hooks/useTranslation";
import { ordersApi, type Order } from "../../lib/api";
import { parseApiError } from "../../lib/api-errors";
import { invalidateOrderDependentQueries } from "../../lib/order-queries";
import { isServiceOrder } from "../products/item-kind";

/** The ids endpoint gives no kinds. Stop as soon as one selected order contains goods. */
export async function allServiceDrafts(
  ids: string[],
  visible: Order[],
  filters: Parameters<typeof ordersApi.getAll>[0],
) {
  const unknown = new Set(ids);
  const check = (orders: Order[]) =>
    orders.every((order) => !unknown.delete(order.id) || isServiceOrder(order));
  if (!ids.length || !check(visible)) return false;
  // Match the newest-first order and 500-id cap of GET /orders/ids.
  for (let offset = 0; unknown.size && offset < ids.length; offset += 100) {
    const { data } = await ordersApi.getAll({
      ...filters,
      offset,
      limit: 100,
      sortBy: "created_at",
      sortOrder: "DESC",
    });
    if (!check(data.data)) return false;
    if (data.data.length < 100) break;
  }
  return unknown.size === 0;
}

/** The goods mutations preflight automatic waybill eviction. Service orders never create one. */
export function useServiceConfirmation(
  actions: ReturnType<typeof useOrders>,
  visible: Order[],
  serviceBatch: boolean,
) {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const refresh = () => {
    void invalidateOrderDependentQueries(cache);
    void cache.invalidateQueries({ queryKey: ["receipts"] });
  };
  const confirm = useMutation({
    mutationFn: ordersApi.confirm,
    onSuccess: ({ data }) => {
      actions.setSelectedOrder((current) =>
        current?.id === data.id ? data : current,
      );
      toast.success(t("orders.orderConfirmed"));
      refresh();
    },
    onError: (error) => {
      toast.error(parseApiError(error).message);
    },
  });
  const approve = useMutation({
    mutationFn: ordersApi.batchApprove,
    onSuccess: ({ data }) => {
      actions.clearSelection();
      actions.handleCloseConfirm();
      toast.success(t("orders.batchApproved", { count: data.approved }));
      refresh();
    },
    onError: (error) => {
      toast.error(parseApiError(error).message);
    },
  });
  const batch = serviceBatch && actions.confirmAction.type === "bulkApprove";
  return {
    ...actions,
    handleConfirm(id: string) {
      const order =
        visible.find((order) => order.id === id) ?? actions.selectedOrder;
      if (order?.id === id && isServiceOrder(order)) {
        if (!confirm.isPending) confirm.mutate(id);
      } else actions.handleConfirm(id);
    },
    isConfirming: actions.isConfirming || confirm.isPending,
    isBatchApproving: actions.isBatchApproving || approve.isPending,
    handleBatchApprove(ids: string[]) {
      approve.reset();
      actions.handleBatchApprove(ids);
    },
    handleConfirmAction(ids: string[] = []) {
      if (batch && ids.length) approve.mutate(ids);
      else actions.handleConfirmAction(ids);
    },
    actionError:
      batch && approve.error
        ? parseApiError(approve.error).message
        : actions.actionError,
  };
}
