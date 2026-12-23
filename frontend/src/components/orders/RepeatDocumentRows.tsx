import { Link } from "react-router-dom";
import { CheckCircle, Lock } from "lucide-react";
import type { DetailsErrors } from "../../lib/document-details";
import type { RetentionFinding } from "../../lib/document-retention";
import { useTranslation } from "../../hooks/useTranslation";
import type { ActPeriod } from "../../services/OrderService";
import { Input } from "../ui/Input";
import { TRIAL_CTA_PATH } from "./repeat-order";
import type { RepeatDocument, RepeatPreview } from "./useRepeatPreview";

type RepeatDocumentRowsProps = {
  preview: RepeatPreview;
  period: ActPeriod;
  periodErrors: DetailsErrors;
  onPeriodChange: (period: ActPeriod) => void;
};

function LockedRow({ type }: { type: RepeatDocument }) {
  const { t } = useTranslation();
  return (
    <li
      data-testid={`repeat-locked-${type}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--color-border)] px-3 py-2"
    >
      <span className="flex items-center gap-2 text-sm text-content-secondary">
        <Lock aria-hidden className="h-3.5 w-3.5 text-warning-base" />
        {t("repeatOrder.documentLocked", { type: t(`documentTypes.${type}`) })}
      </span>
      <Link to={TRIAL_CTA_PATH} className="text-sm font-medium text-accent-base hover:underline">
        {t("repeatOrder.startTrial")}
      </Link>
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

/** The documents issued after the copy: the invoice, then the act with its period; locked ones offer the trial. */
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
              <CheckCircle aria-hidden className="h-3.5 w-3.5 text-success-base" />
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
              <CheckCircle aria-hidden className="h-3.5 w-3.5 text-success-base" />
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
