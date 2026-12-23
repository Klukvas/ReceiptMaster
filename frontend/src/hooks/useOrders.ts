import { useState, useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { receiptsApi, settingsApi, type Order } from "../lib/api";
import { AUTO_RECEIPT_QUERY_KEY } from "./useAutoReceiptSetting";
import { useTranslation } from "./useTranslation";
import {
  orderService,
  type RepeatOrderBody,
} from "../services/OrderService";
import { receiptService } from "../services/ReceiptService";
import { parseApiError } from "../lib/api-errors";
import { showGeneratingToast } from "../lib/generating-toast";
import { invalidateOrderDependentQueries } from "../lib/order-queries";

interface ConfirmAction {
  isOpen: boolean;
  type: "cancel" | "delete" | "bulkDelete" | "bulkApprove" | null;
  order: Order | null;
}

const RECEIPT_POLL_INTERVAL_MS = 4000;

const hasGeneratingReceipt = (orders: Order[]): boolean =>
  orders.some((order) =>
    order.receipts?.some(
      (receipt) =>
        receipt.status === "processing" ||
        receipt.replacement_status === "processing",
    ),
  );

/**
 * Refreshes the orders list while any of its receipts is still generating.
 *
 * The "generating" chip is driven by the order's receipt status, and the only
 * other thing that refreshes it is a `receipt.completed` push. When that push
 * never arrives — socket blocked, connection dropped, event missed — the chip
 * used to spin until the user reloaded the page. Polling from server state also
 * keeps the correlation right: each order clears on its own receipt's status.
 */
export const useReceiptGenerationPolling = (orders: Order[]) => {
  const queryClient = useQueryClient();
  const isGenerating = hasGeneratingReceipt(orders);

  useEffect(() => {
    if (!isGenerating) return;
    const intervalId = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    }, RECEIPT_POLL_INTERVAL_MS);
    return () => clearInterval(intervalId);
  }, [isGenerating, queryClient]);
};

export type RepeatOrderInput = {
  orderId: string;
  body: RepeatOrderBody;
  /** One key per dialog: a retry after a lost response replays instead of copying again. */
  idempotencyKey: string;
};

/**
 * Repeats an order. Errors go to the caller (the dialog shows them where the user is);
 * success refreshes everything an order create moves, including stock and the quota.
 */
export const useRepeatOrder = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ orderId, body, idempotencyKey }: RepeatOrderInput) =>
      orderService.repeatOrder(orderId, body, idempotencyKey),
    onSuccess: () => {
      void invalidateOrderDependentQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["subscription", "status"] });
      // Confirming may auto-create a receipt when the account setting is on.
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
    },
  });
};

export const useOrders = () => {
  const queryClient = useQueryClient();
  const { t } = useTranslation();

  // UI State
  const [showForm, setShowForm] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>({
    isOpen: false,
    type: null,
    order: null,
  });

  // Shown inside the open confirm dialog so a failed action can be retried from there.
  const [actionError, setActionError] = useState<string | null>(null);

  // Selection state
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  const showReceiptEvictionNotice = (limit: number) =>
    toast(t("orders.receiptLimitNotice", { limit }), { duration: 8000 });

  // Confirming creates receipts on its own when the account setting is on; tell the user
  // beforehand-known cases where that pushes the oldest receipts out. Returns the
  // backend's retention limit when it does, else null. A failed lookup must never block
  // the order action itself, so errors count as "no".
  const autoReceiptsEvictionLimit = async (
    newReceipts: number,
  ): Promise<number | null> => {
    const autoReceiptsOn = await queryClient
      .fetchQuery({
        queryKey: AUTO_RECEIPT_QUERY_KEY,
        queryFn: async () =>
          (await settingsApi.getAutoReceipt()).data.data.enabled,
        staleTime: 1000 * 60 * 5,
      })
      .catch(() => false);
    if (!autoReceiptsOn) return null;
    const retention = await receiptsApi
      .getRetention()
      .then((response) => response.data)
      .catch(() => null);
    // limit null: the plan keeps every document.
    if (!retention || retention.limit === null) return null;
    return retention.count + newReceipts > retention.limit
      ? retention.limit
      : null;
  };

  // The order stays in state after closing: the dialog keeps its text while it closes, and its
  // close hands focus back to that order's "More actions" button.
  const closeConfirmDialog = () =>
    setConfirmAction((previous) => ({ ...previous, isOpen: false }));

  const reportActionError = (error: unknown) => {
    const { message } = parseApiError(error);
    toast.error(message);
    setActionError(message);
  };

  // Mutations
  const confirmMutation = useMutation({
    mutationFn: async (id: string) => {
      const evictionLimit = await autoReceiptsEvictionLimit(1);
      const confirmed = await orderService.confirmOrder(id);
      if (evictionLimit !== null) showReceiptEvictionNotice(evictionLimit);
      return confirmed;
    },
    onSuccess: (confirmed) => {
      setSelectedOrder(current => current?.id === confirmed.id ? confirmed : current);
      toast.success(t("orders.orderConfirmed"));
      void invalidateOrderDependentQueries(queryClient);
      // Confirm may auto-create a receipt when the account setting is on.
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
    },
    onError: (error) => toast.error(parseApiError(error).message),
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => orderService.cancelOrder(id),
    onSuccess: () => {
      toast.success(t("orders.orderCancelled"));
      void invalidateOrderDependentQueries(queryClient);
      // A cancel voids the order's documents.
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      closeConfirmDialog();
    },
    onError: reportActionError,
  });

  const deleteOrderMutation = useMutation({
    mutationFn: orderService.deleteOrder,
    onSuccess: () => {
      toast.success(t("orders.orderDeleted"));
      void invalidateOrderDependentQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["products"] });
      queryClient.invalidateQueries({ queryKey: ["subscription", "status"] });
      closeConfirmDialog();
    },
    onError: reportActionError,
  });

  const generateReceiptMutation = useMutation({
    mutationFn: async (orderId: string) => {
      await receiptService.generateReceipt(orderId);
      showGeneratingToast();
    },
    onError: (error) => toast.error(parseApiError(error).message),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });

  const batchApproveMutation = useMutation({
    mutationFn: async (orderIds: string[]) => {
      const evictionLimit = await autoReceiptsEvictionLimit(orderIds.length);
      const approved = await orderService.batchApproveOrders(orderIds);
      if (evictionLimit !== null) showReceiptEvictionNotice(evictionLimit);
      return approved;
    },
    onSuccess: ({ approved }) => {
      toast.success(t("orders.batchApproved", { count: approved }));
      void invalidateOrderDependentQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["receipts"] });
      setSelectedKeys(new Set());
      closeConfirmDialog();
    },
    onError: reportActionError,
  });

  const batchDeleteMutation = useMutation({
    mutationFn: (orderIds: string[]) =>
      orderService.batchDeleteOrders(orderIds),
    onSuccess: ({ deleted }) => {
      toast.success(t("orders.batchDeleted", { count: deleted }));
      void invalidateOrderDependentQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ["subscription", "status"] });
      setSelectedKeys(new Set());
      closeConfirmDialog();
    },
    onError: reportActionError,
  });

  // Action handlers
  const handleConfirm = (id: string) => {
    confirmMutation.mutate(id);
  };

  // The dialog names the order (number, recipient, total), so it needs the whole order.
  const handleCancel = (order: Order) => {
    setActionError(null);
    setConfirmAction({ isOpen: true, type: "cancel", order });
  };

  const handleDeleteOrder = (order: Order) => {
    setActionError(null);
    setConfirmAction({ isOpen: true, type: "delete", order });
  };

  const handleConfirmAction = (validOrderIds: string[] = []) => {
    if (!confirmAction.type) return;
    setActionError(null);

    if (confirmAction.type === "cancel" && confirmAction.order) {
      cancelMutation.mutate(confirmAction.order.id);
    } else if (confirmAction.type === "delete" && confirmAction.order) {
      deleteOrderMutation.mutate(confirmAction.order.id);
    } else if (confirmAction.type === "bulkDelete") {
      if (validOrderIds.length > 0) batchDeleteMutation.mutate(validOrderIds);
    } else if (confirmAction.type === "bulkApprove") {
      if (validOrderIds.length > 0) batchApproveMutation.mutate(validOrderIds);
    }
  };

  const handleCloseConfirm = () => {
    setActionError(null);
    closeConfirmDialog();
  };

  // Generating beyond the retention cap deletes the oldest receipt and breaks its public
  // link, so name that receipt and ask first. A failed lookup must not block generating.
  const [receiptReplacement, setReceiptReplacement] = useState<{
    orderId: string;
    number: string;
    limit: number;
  } | null>(null);

  // Synchronous guard: the retention lookup is async, so a second click lands before the
  // mutation's pending state flips.
  const isGenerateInFlight = useRef(false);

  const handleGenerateReceipt = async (orderId: string) => {
    if (isGenerateInFlight.current) return;
    isGenerateInFlight.current = true;
    try {
      await requestReceiptGeneration(orderId);
    } finally {
      isGenerateInFlight.current = false;
    }
  };

  const requestReceiptGeneration = async (orderId: string) => {
    const retention = await receiptsApi
      .getRetention()
      .then((response) => response.data)
      .catch(() => null);
    if (retention?.replaces && retention.limit !== null) {
      setReceiptReplacement({
        orderId,
        number: retention.replaces.number,
        limit: retention.limit,
      });
      return;
    }
    await generateReceiptMutation.mutateAsync(orderId).catch(() => undefined);
  };

  const confirmReceiptReplacement = () => {
    if (receiptReplacement)
      generateReceiptMutation.mutate(receiptReplacement.orderId);
    setReceiptReplacement(null);
  };

  const handleDownloadReceipt = (receiptId: string) => {
    receiptService.downloadReceipt(receiptId);
  };

  // Synchronous up to the tab it opens: called straight from the click handler.
  const handlePrintReceipt = (receiptId: string) => {
    void receiptService.openReceiptForPrinting(receiptId);
  };

  // Batch action handlers
  // Approving locks the orders against edits (and may create receipts), so ask first.
  const handleBatchApprove = (validOrderIds: string[]) => {
    if (validOrderIds.length > 0) {
      setActionError(null);
      setConfirmAction({ isOpen: true, type: "bulkApprove", order: null });
    }
  };

  const handleBulkDeleteConfirm = () => {
    setActionError(null);
    setConfirmAction({ isOpen: true, type: "bulkDelete", order: null });
  };

  const clearSelection = () => {
    setSelectedKeys(new Set());
  };

  return {
    // UI State
    showForm,
    setShowForm,
    editingOrder,
    setEditingOrder,
    selectedOrder,
    setSelectedOrder,

    // Confirm modal state
    confirmAction,
    actionError,
    handleConfirmAction,
    handleCloseConfirm,

    // Selection state
    selectedKeys,
    setSelectedKeys,

    // Actions
    handleConfirm,
    handleCancel,
    handleDeleteOrder,
    handleGenerateReceipt,
    receiptReplacement,
    confirmReceiptReplacement,
    cancelReceiptReplacement: () => setReceiptReplacement(null),
    handleDownloadReceipt,
    handlePrintReceipt,
    // Batch actions
    handleBatchApprove,
    handleBulkDeleteConfirm,
    clearSelection,

    // Loading states
    isConfirming: confirmMutation.isPending,
    isCancelling: cancelMutation.isPending,
    isDeleting: deleteOrderMutation.isPending,
    isGeneratingReceipt: generateReceiptMutation.isPending,
    isBatchApproving: batchApproveMutation.isPending,
    isBatchDeleting: batchDeleteMutation.isPending,
  };
};
