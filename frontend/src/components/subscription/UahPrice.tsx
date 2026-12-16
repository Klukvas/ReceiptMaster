import { useTranslation } from "../../hooks/useTranslation";
import {
  approxUahMonthly,
  UAH_PER_USD_APPROX,
  type PaidPlan,
} from "../../lib/plan-catalog";
import { useBilling } from "../../providers/BillingProvider";

export function UahPrice({ plan }: { plan: PaidPlan }) {
  const { t, currentLanguage } = useTranslation();
  const { billingEnabled } = useBilling();
  if (!billingEnabled || currentLanguage === "en") return null;
  return (
    <p className="text-sm text-content-secondary">
      {t("pricing.uahApprox", { amount: approxUahMonthly(plan) })}
      <small className="block">
        {t("pricing.uahNote", { rate: UAH_PER_USD_APPROX })}
      </small>
    </p>
  );
}
