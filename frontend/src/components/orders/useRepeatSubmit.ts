import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { ordersApi, type Order } from "../../lib/api";
import { parseApiError } from "../../lib/api-errors";
import { issueDocuments } from "./issue-documents";
import type { RunWithPlan } from "./useIssuePlan";
import { useIssueTemplates } from "./useIssueTemplates";
import { formatOrderNumber } from "../../lib/order-number";
import { useCreateDocument } from "../../hooks/useCreateDocument";
import { useIdempotencyKey } from "../../hooks/useIdempotencyKey";
import { useRepeatOrder } from "../../hooks/useOrders";
import { useTranslation } from "../../hooks/useTranslation";
import type { ActPeriod } from "../../services/OrderService";
import type { RepeatDocument } from "./useRepeatPreview";

export type RepeatRequest = {
  topUpShortfall: boolean;
  /** The documents to issue after the copy, in order; locked ones are left out. */
  documents: readonly RepeatDocument[];
  actPeriod: ActPeriod;
};

/**
 * Repeat, then the invoice, then the act, one after the other. Whatever happens after the copy
 * exists, the user lands on the new order: a document that failed (e.g. 422, requisites missing)
 * is shown there with its Retry, so nothing is left half-done out of sight.
 */
export function useRepeatSubmit(order: Order, onDone: () => void, runWithPlan: RunWithPlan) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repeatOrder = useRepeatOrder();
  const createDocument = useCreateDocument();
  const keyFor = useIdempotencyKey();
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Two quick clicks both see the same idle render; the ref stops the second one.
  const isInFlight = useRef(false);

  const { loading, templates } = useIssueTemplates();

  const submit = async (request: RepeatRequest) => {
    if (isInFlight.current || loading) return;
    isInFlight.current = true;
    setIsSubmitting(true);
    setError("");
    const body = { confirm: true, topUpShortfall: request.topUpShortfall };
    try {
      const result = await issueDocuments({
        runWithPlan,
        source: {
          repeat: async () => {
            const copy = await repeatOrder.mutateAsync({
              orderId: order.id,
              body,
              idempotencyKey: keyFor({ orderId: order.id, ...body }),
            });
            return {
              order: copy.order,
              act: {
                ...request.actPeriod,
                contractRef: copy.contractRef ?? "",
                completionText: "",
              },
            };
          },
        },
        read: async (id) => (await ordersApi.getById(id)).data,
        create: (orderId, body) =>
          createDocument.mutateAsync({ orderId, body }),
        documents: request.documents,
        templates,
      });
      if (!result) return;
      if (result.failure) {
        toast.error(
          t("repeatOrder.documentFailed", {
            type: t(`documentTypes.${result.failure.type}`),
            reason: parseApiError(result.failure.error).message,
          }),
          { duration: 8000 },
        );
      } else if (!result.blocked)
        toast.success(
          t("repeatOrder.done", { number: formatOrderNumber(result.order) }),
        );
      onDone();
      navigate(`/orders?view=${result.order.id}`);
    } catch (repeatError) {
      setError(parseApiError(repeatError).message);
    } finally {
      isInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  return { submit, error, isSubmitting, loading };
}
