import { Link } from "react-router-dom";
import { CheckCircle, Lock } from "lucide-react";
import type { DetailsErrors } from "../../lib/document-details";
import type { RetentionFinding } from "../../lib/document-retention";
import { canSellPlan } from "../../lib/subscriptionApi";
import { useBilling } from "../../providers/BillingProvider";
import { useSubscription } from "../../hooks/useSubscription";
import { navigateOutOfDialogs } from "../../hooks/useBackClosesDialog";
import { useTranslation } from "../../hooks/useTranslation";
import { planDisplayName } from "../../lib/plan-catalog";
import type { ActPeriod } from "../../services/OrderService";
import { Input } from "../ui/Input";
import { SUBSCRIPTION_TAB_PATH, UPGRADE_PLAN } from "./repeat-order";
import type { RepeatDocument, RepeatPreview } from "./useRepeatPreview";

type RepeatDocumentRowsProps = {
  preview: RepeatPreview;
  period: ActPeriod;
  periodErrors: DetailsErrors;
  onPeriodChange: (period: ActPeriod) => void;
};

/** Keep the lock visible even when neither a trial nor checkout is available. */
export function LockedRow({
  type,
  resumeSetup = false,
}: {
  type: RepeatDocument;
  resumeSetup?: boolean;
}) {
  const { t } = useTranslation();
  const { status } = useSubscription();
  const { billingEnabled, isLoading } = useBilling();
  const isTrialAvailable = status?.trial?.status === "available";
  const showAction = isTrialAvailable || canSellPlan(status, billingEnabled && !isLoading);
  return (
    <li
      data-testid={`repeat-locked-${type}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--color-border)] px-3 py-2"
    >
      <span className="flex items-center gap-2 text-sm text-content-secondary">
        <Lock aria-hidden className="h-3.5 w-3.5 shrink-0 text-warning-base" />
        {t("repeatOrder.documentLocked", { type: t(`documentTypes.${type}`) })}
      </span>
      {showAction && (
        <Link
          to={SUBSCRIPTION_TAB_PATH}
          className="inline-flex min-h-11 items-center text-sm font-medium text-accent-base hover:underline"
          onClick={(event) => {
            if (
              !resumeSetup || event.defaultPrevented || event.button !== 0 ||
              event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
            ) return;
            // Replace the dialog marker so Back restores the saved setup on the dashboard.
            event.preventDefault();
            navigateOutOfDialogs(SUBSCRIPTION_TAB_PATH);
          }}
        >
          {isTrialAvailable
            ? t("repeatOrder.startTrial")
            : t("repeatOrder.upgradePlan", { plan: planDisplayName(t, UPGRADE_PLAN) })}
        </Link>
      )}
    </li>
  );
}

function RetentionNote({ type, finding }: { type: RepeatDocument; finding: RetentionFinding }) {
  const { t } = useTranslation();
  const typeName = t(`documentTypes.${type}`);
  return (
    <p className="mt-1 text-xs text-warning-base">
      {finding.kind === "known"
        ? t("repeatOrder.retentionReplaces", { type: typeName, number: finding.number, limit: finding.limit })
        : t("repeatOrder.retentionUnknown", { type: typeName })}
    </p>
  );
}

/** The documents issued after the copy: the invoice, then the act with its period; locked ones offer the trial or an upgrade. */
export function RepeatDocumentRows({ preview, period, periodErrors, onPeriodChange }: RepeatDocumentRowsProps) {
  const { t } = useTranslation();
  const errorText = (field: string) => (periodErrors[field] ? t(periodErrors[field]) : undefined);

  return (
    <section aria-labelledby="repeat-documents-heading" className="space-y-2">
      <h3
        id="repeat-documents-heading"
        className="text-[11px] font-semibold uppercase tracking-wider text-content-tertiary"
      >
        {t("repeatOrder.documentsTitle")}
      </h3>
      <ul className="space-y-2">
        {preview.isAllowed.invoice ? (
          <li data-testid="repeat-document-invoice" className="rounded-lg bg-surface-alt px-3 py-2">
            <span className="flex items-center gap-2 text-sm text-content">
              <CheckCircle aria-hidden className="h-3.5 w-3.5 shrink-0 text-success-base" />
              {t("repeatOrder.invoiceRow")}
            </span>
            {preview.retention.invoice && <RetentionNote type="invoice" finding={preview.retention.invoice} />}
          </li>
        ) : (
          <LockedRow type="invoice" />
        )}
        {preview.isAllowed.act ? (
          <li data-testid="repeat-document-act" className="space-y-2 rounded-lg bg-surface-alt px-3 py-2">
            <span className="flex items-center gap-2 text-sm text-content">
              <CheckCircle aria-hidden className="h-3.5 w-3.5 shrink-0 text-success-base" />
              {t("repeatOrder.actRow")}
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Input
                id="repeat-period-from"
                data-autofocus
                label={t("documents.periodFrom")}
                type="date"
                value={period.from}
                max={period.to || undefined}
                error={errorText("periodFrom")}
                onChange={(event) => onPeriodChange({ ...period, from: event.target.value })}
              />
              <Input
                id="repeat-period-to"
                label={t("documents.periodTo")}
                type="date"
                value={period.to}
                min={period.from || undefined}
                error={errorText("periodTo")}
                onChange={(event) => onPeriodChange({ ...period, to: event.target.value })}
              />
            </div>
            {preview.retention.act && <RetentionNote type="act" finding={preview.retention.act} />}
          </li>
        ) : (
          <LockedRow type="act" />
        )}
      </ul>
    </section>
  );
}
