import { useEffect, useState } from "react";
import { useBilling } from "../providers/BillingProvider";
import { useTranslation } from "./useTranslation";
import { subscriptionApi } from "../lib/subscriptionApi";
import { clearPromoCode, readPromoCode } from "../lib/plan-intent";
import toast from "react-hot-toast";

type CheckoutLoading = "pro" | "business" | "manage" | null;

/**
 * How long the "promo code not applied" notice stays on screen before the checkout replaces
 * the page: long enough to read one sentence, so nobody reaches the payment page expecting a
 * discount it will not show.
 */
const PROMO_REFUSED_NOTICE_MS = 5000;

const pause = (ms: number) =>
  new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export const useCheckout = () => {
  const { billingEnabled } = useBilling();
  const { t } = useTranslation();
  const [loading, setLoading] = useState<CheckoutLoading>(null);

  // Back from the provider's page can restore this one from the back/forward cache with the
  // button still busy; a restored page starts idle again.
  useEffect(() => {
    const resetAfterRestore = (event: PageTransitionEvent) => {
      if (event.persisted) setLoading(null);
    };
    window.addEventListener("pageshow", resetAfterRestore);
    return () => window.removeEventListener("pageshow", resetAfterRestore);
  }, []);

  // Both flows leave the app for a provider-hosted page. window.open after an await is
  // treated as an unrequested popup and blocked, so the page replaces this tab; the
  // provider's return link brings the user back. The button stays busy until the tab unloads.
  const redirectTo = async (
    target: Exclude<CheckoutLoading, null>,
    resolveUrl: () => Promise<string>,
    errorMessage: string,
  ) => {
    if (!billingEnabled) return;
    setLoading(target);
    try {
      window.location.assign(await resolveUrl());
    } catch (error) {
      console.error(`Billing redirect (${target}) failed:`, error);
      toast.error(errorMessage);
      setLoading(null);
    }
  };

  /** The checkout URL; a stored promo code goes along, and a refused one is said out loud first. */
  const resolveCheckoutUrl = async (plan: "pro" | "business") => {
    const promoCode = readPromoCode();
    const { checkoutUrl, discountApplied } = await subscriptionApi.checkout(
      plan,
      promoCode ?? undefined,
    );
    if (promoCode && !discountApplied) {
      // Creem refused it; asking again with the same code would only repeat the refusal.
      clearPromoCode();
      toast.error(t("billing.promoNotApplied", { code: promoCode }), {
        duration: PROMO_REFUSED_NOTICE_MS,
      });
      await pause(PROMO_REFUSED_NOTICE_MS);
    }
    return checkoutUrl;
  };

  const handleUpgrade = (plan: "pro" | "business") =>
    redirectTo(
      plan,
      () => resolveCheckoutUrl(plan),
      t("subscription.checkoutError", "Failed to start checkout"),
    );

  const handleManage = () =>
    redirectTo(
      "manage",
      async () => (await subscriptionApi.portal()).url,
      t("subscription.portalError", "Failed to open billing portal"),
    );

  return { loading, handleUpgrade, handleManage, billingEnabled };
};
