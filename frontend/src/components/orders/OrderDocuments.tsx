import { isServiceOrder } from "../products/item-kind";
import { orderTargets } from "./order-targets";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import toast from "react-hot-toast";
import type { Order, Receipt } from "../../lib/api";
import { parseApiError } from "../../lib/api-errors";
import { showGeneratingToast } from "../../lib/generating-toast";
import { metaFor, currentDocumentsOf, voidedDocumentsOf, type CreateTarget } from "../../lib/document-types";
import { useInFlightIds } from "../../hooks/useInFlightIds";
import { useTranslation } from "../../hooks/useTranslation";
import { receiptService } from "../../services/ReceiptService";
import { Button } from "../ui/Button";
import { CreateDocumentModal } from "./CreateDocumentModal";
import { CustomizeDocumentModal } from "./CustomizeDocumentModal";
import { DocumentCard } from "./DocumentCard";
import { VoidedDocumentHistory } from "./VoidedDocumentHistory";
import { VoidDocumentModal } from "./VoidDocumentModal";
import { needsIssuePlan, useIssuePlan } from "./useIssuePlan";
import { isDocumentTypeAllowed } from "../../lib/subscriptionApi";
import { PlanLockButton } from "../subscription/PlanLock";

type OrderDocumentsProps = {
  order: Order;
  onDownload: (documentId: string) => void;
  onPrint: (documentId: string) => void;
  onShare: (documentId: string) => void;
};

/** Every document of the order with its own actions, plus entries to create the missing ones. */
export function OrderDocuments({ order, onDownload, onPrint, onShare }: OrderDocumentsProps) {
  const { t } = useTranslation();
  const [creating, setCreating] = useState<CreateTarget | null>(null);
  const [replacing, setReplacing] = useState<Receipt | null>(null);
  const [voiding, setVoiding] = useState<Receipt | null>(null);
  const queryClient = useQueryClient();
  const plan = useIssuePlan();

  const service = isServiceOrder(order);
  const canIssue = (type: string) =>
    needsIssuePlan(service, type) ? plan.permits(type) : isDocumentTypeAllowed(plan.status, type);
  const { inFlightIds: retryingIds, runOnce } = useInFlightIds();
  const retry = (document: Receipt) =>
    runOnce(document.id, async () => {
      const type = document.document_type;
      if (needsIssuePlan(service, type)) {
        try {
          const started = await plan.runWithPlan(type, () => receiptService.retryDocument(order.id, type));
          if (!started) return;
          showGeneratingToast();
        } catch (error) {
          toast.error(parseApiError(error).message);
        }
      } else await receiptService.retryDocumentWithFeedback(order.id, type);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orders"] }),
        queryClient.invalidateQueries({ queryKey: ["receipts"] }),
      ]);
    });

  const documents = currentDocumentsOf(order);
  const targets = orderTargets(order);
  if (documents.length === 0 && targets.length === 0) return null;
  const creatable = targets.filter((type) => plan.resolved || !needsIssuePlan(service, type));

  return (
    <section aria-labelledby="order-documents-heading" className="mt-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3
          id="order-documents-heading"
          tabIndex={-1}
          className="text-[11px] outline-none font-semibold uppercase tracking-wider text-content-tertiary"
        >
          {t("documents.sectionTitle")}
        </h3>
        <div className="flex flex-wrap gap-2">
          {creatable.length < targets.length && (
            plan.isLoading ? (
              <span role="status">{t("common.loading")}</span>
            ) : (
              <div role="alert">
                {t("subscription.loadFailed")}
                <Button onClick={plan.retry}>{t("common.retry")}</Button>
              </div>
            )
          )}
          {creatable.map((type) =>
              canIssue(type) ? (
                <Button key={type} size="sm" variant="outline" onClick={() => setCreating(type)}>
                  <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  {t("documents.addButton", { type: t(metaFor(type).labelKey) })}
                </Button>
              ) : (
                // Not in the plan: the type stays listed, locked, instead of vanishing.
                <PlanLockButton
                  key={type}
                  reason="documentTypes"
                  size="sm"
                  testId={`document-type-lock-${type}`}
                  subject={t("documents.addButton", { type: t(metaFor(type).labelKey) })}
                  label={t(metaFor(type).labelKey)}
                />
              ),
          )}
        </div>
      </div>
      {documents.length > 0 ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {documents.map((document) => (
            <DocumentCard
              key={document.id}
              document={document}
              isRetrying={
                retryingIds.has(document.id) ||
                (needsIssuePlan(service, document.document_type) && !canIssue(document.document_type))
              }
              isOrderCancelled={order.status === "cancelled"}
              actions={{
                onDownload,
                onPrint,
                onShare,
                onReplace: setReplacing,
                onVoid: setVoiding,
                onRetry: (document) => void retry(document),
              }}
              footer={
                <VoidedDocumentHistory
                  documents={voidedDocumentsOf(order, document.document_type)}
                  onDownload={onDownload}
                />
              }
            />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-content-tertiary">{t("documents.empty")}</p>
      )}
      {creating && <CreateDocumentModal order={order} type={creating} onClose={() => setCreating(null)} />}
      {replacing && (
        <CustomizeDocumentModal order={order} document={replacing} onClose={() => setReplacing(null)} />
      )}
      {voiding && (
        <VoidDocumentModal
          document={voiding}
          focusFallbackId="order-documents-heading"
          onClose={() => setVoiding(null)}
        />
      )}
    </section>
  );
}
