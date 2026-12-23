import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import type { DocumentRequestBody, Order } from "../../lib/api";
import { parseApiError } from "../../lib/api-errors";
import { buildActDetails } from "../../lib/document-details";
import { formatOrderNumber } from "../../lib/order-number";
import { useCreateDocument } from "../../hooks/useCreateDocument";
import { useIdempotencyKey } from "../../hooks/useIdempotencyKey";
import { useRepeatOrder } from "../../hooks/useOrders";
import { useTranslation } from "../../hooks/useTranslation";
import type { ActPeriod, RepeatOrderResult } from "../../services/OrderService";
import type { RepeatDocument } from "./useRepeatPreview";

export type RepeatRequest = {
  topUpShortfall: boolean;
  /** The documents to issue after the copy, in order; locked ones are left out. */
  documents: readonly RepeatDocument[];
  actPeriod: ActPeriod;
};

/** The request body of one follow-up document; the invoice term follows the account default. */
function documentBody(
  type: RepeatDocument,
  result: RepeatOrderResult,
  period: ActPeriod,
): DocumentRequestBody {
  // No details: the server applies the account's default payment term.
  if (type === "invoice") return { type: "invoice" };
  const built = buildActDetails({
    contractRef: result.contractRef ?? "",
    completionText: "",
    from: period.from,
    to: period.to,
  });
  // The dialog validated the period already; an invalid one falls back to the server's default.
  return { type: "act", details: built.ok ? built.value : {} };
}

/**
 * Repeat, then the invoice, then the act, one after the other. Whatever happens after the copy
 * exists, the user lands on the new order: a document that failed (e.g. 422, requisites missing)
 * is shown there with its Retry, so nothing is left half-done out of sight.
 */
export function useRepeatSubmit(order: Order, onDone: () => void) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const repeatOrder = useRepeatOrder();
  const createDocument = useCreateDocument();
  const keyFor = useIdempotencyKey();
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  // Two quick clicks both see the same idle render; the ref stops the second one.
  const isInFlight = useRef(false);

  const issueDocuments = async (
    request: RepeatRequest,
    result: RepeatOrderResult,
  ) => {
    for (const type of request.documents) {
      try {
        await createDocument.mutateAsync({
          orderId: result.order.id,
          body: documentBody(type, result, request.actPeriod),
        });
      } catch (documentError) {
        toast.error(
          t("repeatOrder.documentFailed", {
            type: t(`documentTypes.${type}`),
            reason: parseApiError(documentError).message,
          }),
          { duration: 8000 },
        );
        return false;
      }
    }
    return true;
  };

  const submit = async (request: RepeatRequest) => {
    if (isInFlight.current) return;
    isInFlight.current = true;
    setIsSubmitting(true);
    setError("");
    const body = { confirm: true, topUpShortfall: request.topUpShortfall };
    try {
      const result = await repeatOrder.mutateAsync({
        orderId: order.id,
        body,
        idempotencyKey: keyFor({ orderId: order.id, ...body }),
      });
      const isComplete = await issueDocuments(request, result);
      if (isComplete)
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

  return { submit, error, isSubmitting };
}
