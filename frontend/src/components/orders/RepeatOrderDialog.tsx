import { isService } from "../products/item-kind";
import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { formatCurrency, type Order } from "../../lib/api";
import { periodErrors as periodErrorsOf } from "../../lib/document-details";
import { formatOrderNumber } from "../../lib/order-number";
import { useTranslation } from "../../hooks/useTranslation";
import type { ActPeriod } from "../../services/OrderService";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { RepeatDocumentRows } from "./RepeatDocumentRows";
import {
  REPEAT_DOCUMENTS,
  useRepeatPreview,
  type RepeatPreview,
} from "./useRepeatPreview";
import { useRepeatSubmit } from "./useRepeatSubmit";

type RepeatOrderDialogProps = {
  order: Order;
  isOpen: boolean;
  onClose: () => void;
};

const EMPTY_PERIOD: ActPeriod = { from: "", to: "" };

function StockNote({
  preview,
  productId,
  service,
  qty,
}: {
  preview: RepeatPreview;
  productId: string;
  service: boolean;
  qty: number;
}) {
  const { t } = useTranslation();
  if (preview.deletedProductIds.has(productId))
    return (
      <span className="text-xs text-danger-base">
        {service
          ? t("services.deleted", { defaultValue: "This service was deleted" })
          : t("repeatOrder.productDeleted")}
      </span>
    );
  if (service) return null;
  const available = preview.stockById.get(productId);
  if (available === undefined) return null;
  return available >= qty ? (
    <span className="text-xs text-content-tertiary">
      {t("repeatOrder.inStock", { count: available })}
    </span>
  ) : (
    <span className="text-xs text-warning-base">
      {t("repeatOrder.notEnough", { available, needed: qty })}
    </span>
  );
}

function LinesPreview({
  order,
  preview,
}: {
  order: Order;
  preview: RepeatPreview;
}) {
  const { t } = useTranslation();
  return (
    <section aria-label={t("repeatOrder.linesTitle")}>
      <ul className="divide-y divide-[var(--color-border-light)] rounded-lg border border-[var(--color-border)]">
        {order.items.map((item) => (
          <li
            key={item.id}
            data-testid="repeat-line"
            className="flex items-start justify-between gap-3 px-3 py-2"
          >
            <div className="min-w-0">
              <p
                className="line-clamp-2 break-words text-sm font-medium text-content"
                title={item.product_name}
              >
                {item.product_name}
              </p>
              <p className="text-xs tabular-nums text-content-secondary">
                {item.qty} ×{" "}
                {formatCurrency(item.unit_price_cents, order.currency)}
              </p>
              <StockNote
                preview={preview}
                productId={item.product_id}
                service={isService(item)}
                qty={item.qty}
              />
            </div>
            <span className="shrink-0 text-sm font-medium tabular-nums text-content">
              {formatCurrency(item.unit_price_cents * item.qty, order.currency)}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 flex justify-between text-sm font-semibold text-content">
        <span>{t("repeatOrder.total")}</span>
        <span className="tabular-nums">
          {formatCurrency(order.total_cents, order.currency)}
        </span>
      </p>
    </section>
  );
}

function TopUpOption({
  preview,
  checked,
  onChange,
}: {
  preview: RepeatPreview;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const [single] = preview.shortfalls;
  const label =
    preview.shortfalls.length === 1
      ? t("repeatOrder.topUpOne", {
          available: single.available,
          missing: single.missing,
          name: single.name,
        })
      : t("repeatOrder.topUpMany", { count: preview.shortfalls.length });
  return (
    <div className="rounded-lg bg-[var(--color-warning-light)] px-3 py-2">
      <label className="flex items-start gap-2 text-sm text-content">
        <input
          type="checkbox"
          className="mt-0.5 h-4 w-4"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
      {!checked && (
        <p className="mt-1 text-xs text-content-secondary">
          {t("repeatOrder.shortfallBlocked")}
        </p>
      )}
    </div>
  );
}

/**
 * "Repeat for a month": one look at what will be copied (lines, prices, stock) and which
 * documents follow, then one button. The copy, the invoice and the act are made in that order.
 */
export function RepeatOrderDialog({
  order,
  isOpen,
  onClose,
}: RepeatOrderDialogProps) {
  const { t } = useTranslation();
  const preview = useRepeatPreview(order, isOpen);
  const { submit, error, isSubmitting, loading } = useRepeatSubmit(
    order,
    onClose,
    preview.runWithPlan,
  );
  const [topUpShortfall, setTopUpShortfall] = useState(true);
  const [editedPeriod, setEditedPeriod] = useState<ActPeriod | null>(null);
  const [isPeriodChecked, setIsPeriodChecked] = useState(false);

  const period = editedPeriod ?? preview.suggestedPeriod ?? EMPTY_PERIOD;
  // Only the act carries a period; its errors show once the user has tried to submit.
  const currentPeriodErrors = preview.isAllowed.act
    ? periodErrorsOf({ contractRef: "", completionText: "", ...period })
    : {};
  const errors = isPeriodChecked ? currentPeriodErrors : {};
  const hasShortfall = preview.shortfalls.length > 0;
  const isBlocked =
    loading ||
    preview.planUnavailable ||
    preview.isLoading ||
    preview.deletedProductIds.size > 0 ||
    (hasShortfall && !topUpShortfall);

  const handleSubmit = () => {
    if (isBlocked || !preview.isPlanCurrent()) return;
    setIsPeriodChecked(true);
    if (Object.keys(currentPeriodErrors).length > 0) return;
    void submit({
      topUpShortfall: hasShortfall && topUpShortfall,
      documents: REPEAT_DOCUMENTS.filter((type) => preview.isAllowed[type]),
      actPeriod: period,
    });
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      size="md"
      title={t("repeatOrder.title", { number: formatOrderNumber(order) })}
    >
      {/* The dialog renders inside a table row (row actions): its clicks must not open the row. */}
      <div
        className="space-y-4"
        data-testid="repeat-order-dialog"
        onClick={(event) => event.stopPropagation()}
      >
        <p className="text-sm text-content-secondary">
          {t("repeatOrder.intro", { recipient: order.recipient?.name ?? "—" })}
        </p>
        <LinesPreview order={order} preview={preview} />
        {hasShortfall && (
          <TopUpOption
            preview={preview}
            checked={topUpShortfall}
            onChange={setTopUpShortfall}
          />
        )}
        {preview.planLoading ? (
          <p role="status">{t("common.loading")}</p>
        ) : preview.planUnavailable ? (
          <div role="alert">
            {t("subscription.loadFailed")}
            <Button onClick={preview.retryPlan}>{t("common.retry")}</Button>
          </div>
        ) : (
          <RepeatDocumentRows
            preview={preview}
            period={period}
            periodErrors={errors}
            onPeriodChange={setEditedPeriod}
          />
        )}
        {error && (
          <p
            role="alert"
            className="flex items-start gap-2 text-sm text-danger-base"
          >
            <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={isSubmitting}>
            {t("common.cancel")}
          </Button>
          {/* softDisabled keeps it focusable while blocked or loading: the dialog can open on it
              (Free has no period field) and focus stays here after a failed repeat. */}
          <Button
            onClick={handleSubmit}
            disabled={isBlocked}
            loading={isSubmitting}
            softDisabled
            data-autofocus={!preview.isAllowed.act || undefined}
          >
            {t("repeatOrder.submit")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
