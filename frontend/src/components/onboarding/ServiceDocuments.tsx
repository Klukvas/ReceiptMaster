import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "../../hooks/useTranslation";
import { parseApiError } from "../../lib/api-errors";
import { documentOf } from "../../lib/document-types";
import { isPurgedDocument } from "../../lib/document-actions";
import { receiptService } from "../../services/ReceiptService";
import { DocumentStatusBadge } from "../documents/DocumentStatusBadge";
import { Button } from "../ui/Button";
import { LockedRow } from "../orders/RepeatDocumentRows";
import type { RepeatDocument } from "../orders/useRepeatPreview";
import { readOrder } from "./service-setup";

type Props = {
  id: string;
  busy: boolean;
  documents: readonly RepeatDocument[];
  actAllowed: boolean;
  issue: (types: readonly RepeatDocument[]) => void;
  finish: () => void;
  review: () => void;
};

export function ServiceDocuments({
  id,
  busy,
  documents,
  actAllowed,
  issue,
  finish,
  review,
}: Props) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: ["onboarding-documents", id],
    queryFn: () => readOrder(id),
    enabled: !busy,
    staleTime: 0,
    refetchInterval: (query) =>
      query.state.data?.receipts?.some((row) => row.status === "processing")
        ? 1800
        : false,
  });
  const order = query.data;
  // A previous read may still say draft while the confirm response was lost.
  // Do not reopen edits or retry from that cached snapshot.
  if (busy || query.isLoading || (order?.status === "draft" && query.isFetching))
    return <p role="status">{t("orders.receiptProcessing")}</p>;
  if (query.error || !order)
    return (
      <div role="alert">
        {query.error && parseApiError(query.error).message}
        <Button type="button" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  if (order.status === "draft") {
    const invoiceOnly = documents.includes("act") && !actAllowed;
    return (
      <div className="flex flex-wrap gap-2">
        {invoiceOnly && (
          <ul className="w-full"><LockedRow type="act" resumeSetup /></ul>
        )}
        <Button type="button" variant="outline" onClick={review}>
          {t("onboarding.back")}
        </Button>
        <Button type="button" onClick={() => issue(invoiceOnly ? ["invoice"] : documents)}>
          {invoiceOnly
            ? t("services.issueInvoice", { defaultValue: "Confirm and create invoice" })
            : t("common.retry")}
        </Button>
      </div>
    );
  }
  const ready = documents.every(
    (type) =>
      (type === "act" && !actAllowed) ||
      documentOf(order, type)?.status === "generated",
  );
  const invoice = documentOf(order, "invoice");
  return (
    <div className="space-y-4" aria-live="polite">
      <ul className="space-y-3">
        {documents.map((type) => {
          const row = documentOf(order, type);
          const title = t(`documentTypes.${type}`);
          if (
            type === "act" &&
            !actAllowed &&
            (!row || row.status === "failed")
          )
            return <LockedRow key={type} type={type} resumeSetup />;
          return (
            <li
              key={type}
              data-document-type={type}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-alt p-3 text-sm text-content"
            >
              <span className="font-medium">
                {title} {row?.number}
              </span>
              {row && (
                <DocumentStatusBadge
                  status={row.status}
                  replacementStatus={row.replacement_status}
                />
              )}
              {row?.status === "generated" && !isPurgedDocument(row) && (
                <Button
                  type="button"
                  className="min-h-11"
                  variant="outline"
                  onClick={() => void receiptService.downloadReceipt(row.id)}
                >
                  {t("documents.download")}
                </Button>
              )}
              {order.status === "confirmed" &&
                (!row || row.status === "failed") && (
                  <Button
                    type="button"
                    className="min-h-11"
                    variant="outline"
                    disabled={
                      type === "act" &&
                      (!invoice || invoice.status === "failed")
                    }
                    onClick={() => issue([type])}
                  >
                    {row
                      ? t("receipts.retryGeneration")
                      : t("documents.addButton", { type: title })}
                  </Button>
                )}
            </li>
          );
        })}
      </ul>
      {ready && (
        <Button className="min-h-11 w-full" type="button" onClick={finish}>
          {t("onboarding.finish")}
        </Button>
      )}
    </div>
  );
}
