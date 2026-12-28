import { useTranslation } from "../../hooks/useTranslation";
import type { useOrders } from "../../hooks/useOrders";
import { formatOrderNumber } from "../../lib/order-number";
import { formatCurrency } from "../../lib/api";
import { isServiceOrder } from "../products/item-kind";
import { ConfirmModal } from "../ui/ConfirmModal";

/** The order's "More actions" button that is on screen (the table row's or the phone card's). */
const orderActionsTrigger = (orderId: string | undefined) =>
  orderId === undefined
    ? null
    : (Array.from(
        document.querySelectorAll<HTMLElement>(
          `[data-order-actions="${CSS.escape(orderId)}"]`,
        ),
      ).find((element) => element.getClientRects().length > 0) ?? null);

export function OrderConfirmation({
  actions,
  bulkIds,
  serviceBatch,
}: {
  actions: ReturnType<typeof useOrders>;
  bulkIds: string[];
  serviceBatch: boolean;
}) {
  const { t } = useTranslation();
  const {
    confirmAction,
    handleCloseConfirm,
    handleConfirmAction,
    actionError,
    isCancelling,
    isBatchDeleting,
    isBatchApproving,
    isDeleting,
  } = actions;
  const bulkCount = bulkIds.length;
  const cancelTargetIsDraft = confirmAction.order?.status === "draft";
  return (
    <ConfirmModal
      isOpen={
        confirmAction.isOpen &&
        ((confirmAction.type !== "bulkDelete" &&
          confirmAction.type !== "bulkApprove") ||
          bulkCount > 0)
      }
      onClose={handleCloseConfirm}
      onConfirm={() => handleConfirmAction(bulkIds)}
      errorMessage={actionError}
      // Opened from the order details, whose button is gone by then: back to the row's menu.
      returnFocus={() => orderActionsTrigger(confirmAction.order?.id)}
      title={
        confirmAction.type === "cancel"
          ? t("orders.cancelOrder", "Cancel Order")
          : confirmAction.type === "bulkDelete"
            ? t("orders.batchDeleteTitle")
            : confirmAction.type === "bulkApprove"
              ? t("orders.batchApproveTitle")
              : t("orders.deleteOrder")
      }
      message={
        confirmAction.type === "cancel"
          ? confirmAction.order &&
            isServiceOrder(confirmAction.order) &&
            !cancelTargetIsDraft
            ? t("services.cancel", {
                defaultValue:
                  "Cancel this order? Its documents will be voided and public links revoked.",
              })
            : cancelTargetIsDraft
              ? t(
                  "orders.cancelOrderMessage",
                  "Are you sure you want to cancel this order?",
                )
              : `${t(
                  "orders.cancelOrderMessage",
                  "Are you sure you want to cancel this order?",
                )} ${t(
                  "orders.cancelConfirmedWarning",
                  "This order is confirmed: cancelling voids its receipt and revokes any public share link. Stock is not returned — delete the order to return it.",
                )}`
          : confirmAction.type === "bulkDelete"
            ? t("orders.batchDeleteMessage", { count: bulkCount })
            : confirmAction.type === "bulkApprove"
              ? serviceBatch
                ? t("services.approve", {
                    defaultValue:
                      "Approve the selected orders ({{total}})? You won’t be able to edit them.",
                    total: bulkCount,
                  })
                : t("orders.batchApproveMessage", { count: bulkCount })
              : t("orders.deleteOrderMessage")
      }
      confirmLabel={
        confirmAction.type === "cancel"
          ? t("orders.cancelOrder", "Cancel Order")
          : confirmAction.type === "bulkApprove"
            ? t("orders.batchApprove")
            : t("common.delete")
      }
      dismissLabel={
        confirmAction.type === "cancel"
          ? t("orders.keepOrder", "Keep order")
          : undefined
      }
      itemName={
        confirmAction.order
          ? `${formatOrderNumber(confirmAction.order)} · ${confirmAction.order.recipient?.name ?? t("orders.unknownRecipient", "Unknown recipient")} · ${formatCurrency(confirmAction.order.total_cents, confirmAction.order.currency)}`
          : undefined
      }
      variant={
        confirmAction.type === "cancel" || confirmAction.type === "bulkApprove"
          ? "warning"
          : "danger"
      }
      isLoading={
        confirmAction.type === "cancel"
          ? isCancelling
          : confirmAction.type === "bulkDelete"
            ? isBatchDeleting
            : confirmAction.type === "bulkApprove"
              ? isBatchApproving
              : isDeleting
      }
    />
  );
}
