import { PLAN_CATALOG } from "../../lib/plan-catalog";
import { useTranslation } from "../../hooks/useTranslation";
import { useBilling } from "../../providers/BillingProvider";

const topics = [
  "documents",
  "free",
  "receipt",
  "fiscal",
  "language",
  "share",
  "paid",
] as const;

export function FaqSection() {
  const { t } = useTranslation();
  const { billingEnabled } = useBilling();
  return (
    <section className="landing-section" aria-labelledby="faq-title">
      <h2 id="faq-title">{t("landing.faq.title")}</h2>
      <div className="mt-6 max-w-3xl divide-y divide-[var(--color-border)]">
        {topics
          .filter((topic) => topic !== "paid" || billingEnabled)
          .map((topic) => (
            <details key={topic} className="py-2">
              <summary className="cursor-pointer py-3 font-semibold">
                {t(`landing.faq.${topic}.question`)}
              </summary>
              <p className="pb-3">
                {t(`landing.faq.${topic}.answer`, {
                  orders: PLAN_CATALOG.free.ordersPerMonth,
                  products: PLAN_CATALOG.free.products,
                  recipients: PLAN_CATALOG.free.recipients,
                  startPrice: PLAN_CATALOG.pro.monthlyPriceUsd,
                  proPrice: PLAN_CATALOG.business.monthlyPriceUsd,
                  startOrders: PLAN_CATALOG.pro.ordersPerMonth,
                  proOrders: PLAN_CATALOG.business.ordersPerMonth,
                })}
              </p>
            </details>
          ))}
      </div>
    </section>
  );
}
