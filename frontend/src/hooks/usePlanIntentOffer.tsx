import { useCallback, useEffect, useState } from "react";
import { readPlanIntent, clearPlanIntent } from "../lib/plan-intent";
import { canSellPlan, hasLiveSubscription } from "../lib/subscriptionApi";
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
  const eligible =
    canSellPlan(status, billingEnabled && !isLoading);
  useEffect(() => {
    if (status && (status.plan !== "free" || hasLiveSubscription(status))) {
      clearPlanIntent();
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
  return {
    show,
    banner: eligible && pending && (
      <button
        className="mb-4 rounded-lg bg-elevated p-3 text-accent-base underline"
        onClick={show}
      >
        {t("planIntent.banner", { plan: planDisplayName(t, pending) })}
      </button>
    ),
    modal: eligible && offer && (
      <UpgradeModal
        isOpen
        preferredPlan={offer}
        onClose={() => setOffer(null)}
      />
    ),
  };
}
