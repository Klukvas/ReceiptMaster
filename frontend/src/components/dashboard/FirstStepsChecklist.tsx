import { Link } from "react-router-dom";
import { Check, Circle } from "lucide-react";
import { useFirstSteps } from "../../hooks/useFirstSteps";
import { useTranslation } from "../../hooks/useTranslation";
import { sellerSettingsLink } from "../../lib/document-requisites";

export function FirstStepsChecklist({
  userId,
  orders,
}: {
  userId: string;
  orders?: number;
}) {
  const { t, currentLanguage } = useTranslation();
  const { done, hidden, company, dismiss } = useFirstSteps(userId, orders);
  if (hidden) return null;
  const missing = [
    ...(!company?.companyTaxId ? ["seller.taxId"] : []),
    ...(!company?.companyIban ? ["seller.iban"] : []),
  ];
  const links = {
    company: sellerSettingsLink(missing),
    order: "/orders?create=1",
    pdf: "/orders",
    link: "/documents",
  };
  return (
    <section
      className="rounded-lg border bg-elevated p-5"
      data-testid="first-steps"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t("firstSteps.title")}</h2>
        <button type="button" className="text-sm underline" onClick={dismiss}>
          {t("firstSteps.dismiss")}
        </button>
      </div>
      <ul className="mt-3 space-y-2">
        {(Object.keys(links) as (keyof typeof links)[]).map((step) => {
          const Icon = done[step] ? Check : Circle;
          return (
            <li key={step}>
              <Link
                to={links[step]}
                className="inline-flex items-center gap-2 underline"
              >
                <Icon size={16} aria-hidden />
                <span className="sr-only">
                  {t(
                    done[step] ? "firstSteps.done" : "firstSteps.pending",
                  )}{" "}
                </span>
                {t(`firstSteps.${step}`)}
              </Link>
              {step === "company" &&
                currentLanguage !== "en" &&
                missing.length > 0 && (
                  <p className="text-sm text-content-secondary">
                    {t("onboarding.step1.requisitesHint")}
                  </p>
                )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
