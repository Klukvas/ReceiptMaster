import { useCallback, useEffect, useState } from "react";
import {
  readPlanIntent,
  clearPlanIntent,
  clearPromoCode,
} from "../lib/plan-intent";
import {
  canSellPlan,
  hasLiveSubscription,
  isTrialActive,
} from "../lib/subscriptionApi";
import { formatDateOnly } from "../lib/api";
import { planDisplayName, type PaidPlan } from "../lib/plan-catalog";
import { UpgradeModal } from "../components/subscription/UpgradeModal";
import { useSubscription } from "./useSubscription";
import { useTranslation } from "./useTranslation";
import { useBilling } from "../providers/BillingProvider";

export function usePlanIntentOffer() {
  const { t } = useTranslation();
  const { status } = useSubscription();
  const { billingEnabled, isLoading } = useBilling();
  const [pending, setPending] = useState(() => readPlanIntent());
  const [offer, setOffer] = useState<PaidPlan | null>(null);
  const [requested, setRequested] = useState(false);
  // The chosen plan is the one the trial already gives: there is nothing to sell yet, so the
  // dashboard says the plan is on instead. The intent is kept for when the trial ends.
  const isCoveredByTrial = isTrialActive(status) && pending === "pro";
  const eligible =
    canSellPlan(status, billingEnabled && !isLoading) && !isCoveredByTrial;
  useEffect(() => {
    // The stored plan, not the trial's: a trial account has paid for nothing yet.
    if (status && (status.paidPlan !== "free" || hasLiveSubscription(status))) {
      clearPlanIntent();
      clearPromoCode();
      setPending(null);
      setOffer(null);
    }
  }, [status]);
  const show = useCallback(() => {
    if (pending) setRequested(true);
  }, [pending]);

  // A completion can arrive while the status or billing capability is still loading.
  useEffect(() => {
    if (!requested || !eligible || !pending) return;
    const plan = readPlanIntent();
    setRequested(false);
    setPending(null);
    setOffer(plan);
  }, [requested, eligible, pending]);

  useEffect(() => {
    if (eligible && offer) clearPlanIntent();
  }, [eligible, offer]);

  const trialNote = isCoveredByTrial && billingEnabled && !isLoading && (
    <p
      className="mb-4 rounded-lg bg-elevated p-3 text-sm text-content-secondary"
      data-testid="plan-intent-trial"
    >
      {t("trial.intentCovered", {
        plan: planDisplayName(t, "pro"),
        date: formatDateOnly(status.trial.endsAt),
      })}
    </p>
  );

  return {
    show,
    banner:
      trialNote ||
      (eligible && pending && (
        <button
          className="mb-4 rounded-lg bg-elevated p-3 text-accent-base underline"
          onClick={show}
        >
          {t("planIntent.banner", { plan: planDisplayName(t, pending) })}
        </button>
      )),
    modal: eligible && offer && (
      <UpgradeModal
        isOpen
        preferredPlan={offer}
        onClose={() => setOffer(null)}
      />
    ),
  };
}
