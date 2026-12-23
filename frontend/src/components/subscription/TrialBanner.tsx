import { useCallback, useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Clock, Crown, Info } from "lucide-react";
import { Button } from "../ui/Button";
import { useTranslation } from "../../hooks/useTranslation";
import { useSubscription } from "../../hooks/useSubscription";
import { useCheckout } from "../../hooks/useCheckout";
import { formatDateOnly } from "../../lib/api";
import { PLAN_CATALOG, planDisplayName } from "../../lib/plan-catalog";
import { isTrialActive } from "../../lib/subscriptionApi";
import { TRIAL_ENDING_SOON_DAYS, trialDaysLeft, useStartTrial } from "./trial";

/** The plan the own trial runs on (stored as "pro"). */
const TRIAL_PLAN = "pro" as const;
const BANNER_CLASS =
  "mb-4 flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center";
const ACCENT_CLASS = "border-[var(--color-border)] bg-[var(--color-accent-light)]";
const WARNING_CLASS = "border-warning-base bg-[var(--color-warning-light)]";
/** Full width and 44px tall on a phone, whatever the pointer; compact beside the text from sm. */
const ACTION_CLASS = "w-full shrink-0 max-sm:min-h-11 sm:w-auto";

interface TrialBannerProps {
  /**
   * Show the start offer and the "unavailable" note. A running trial is shown on every page;
   * the offer only where the layout asks for it, so it does not follow the user everywhere.
   */
  showOffer: boolean;
  /** False where the page itself already sells Start (the plan cards on the subscription tab). */
  showPurchase: boolean;
}

const ActiveTrial = ({
  endsAt,
  showPurchase,
  focusOnMount,
  onFocused,
}: {
  endsAt: string;
  showPurchase: boolean;
  /** Right after a start: the offer the user pressed is gone, so focus lands here instead. */
  focusOnMount: boolean;
  onFocused: () => void;
}) => {
  const { t } = useTranslation();
  const regionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!focusOnMount) return;
    regionRef.current?.focus();
    onFocused();
  }, [focusOnMount, onFocused]);
  const { loading, handleUpgrade, billingEnabled } = useCheckout();
  const plan = planDisplayName(t, TRIAL_PLAN);
  const daysLeft = trialDaysLeft(endsAt);
  const isEndingSoon = daysLeft <= TRIAL_ENDING_SOON_DAYS;
  return (
    <section
      ref={regionRef}
      tabIndex={-1}
      aria-label={t("trial.regionLabel", { plan })}
      data-testid="trial-banner"
      data-trial="active"
      className={clsx(BANNER_CLASS, isEndingSoon ? WARNING_CLASS : ACCENT_CLASS)}
    >
      <Clock
        aria-hidden="true"
        className={clsx(
          "hidden h-5 w-5 shrink-0 sm:block",
          isEndingSoon ? "text-warning-base" : "text-accent-base",
        )}
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-semibold text-content">
          {daysLeft > 0
            ? t("trial.active.daysLeft", { plan, count: daysLeft })
            : t("trial.active.endsToday", { plan })}
        </p>
        <p className="text-sm text-content-secondary">
          {t("trial.active.endsOn", { date: formatDateOnly(endsAt) })}
        </p>
        <p className="text-xs text-content-secondary">
          {t("trial.active.retentionNote", {
            limit: PLAN_CATALOG.free.documentsKeptPerType ?? 0,
          })}
        </p>
      </div>
      {billingEnabled && showPurchase && (
        <Button
          type="button"
          size="sm"
          className={ACTION_CLASS}
          loading={loading === TRIAL_PLAN}
          disabled={!!loading}
          softDisabled
          onClick={() => void handleUpgrade(TRIAL_PLAN)}
        >
          {t("billing.buyPlan", { plan })}
        </Button>
      )}
    </section>
  );
};

const TrialOffer = ({ onStarted }: { onStarted: () => void }) => {
  const { t } = useTranslation();
  const { isStarting, start } = useStartTrial();
  const plan = planDisplayName(t, TRIAL_PLAN);
  return (
    <section
      aria-label={t("trial.regionLabel", { plan })}
      data-testid="trial-banner"
      data-trial="available"
      className={clsx(BANNER_CLASS, ACCENT_CLASS)}
    >
      <Crown aria-hidden="true" className="hidden h-5 w-5 shrink-0 text-accent-base sm:block" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-sm font-semibold text-content">
          {t("trial.offer.title", { plan })}
        </p>
        <p className="text-sm text-content-secondary">{t("trial.offer.description")}</p>
      </div>
      <Button
        type="button"
        size="sm"
        className={ACTION_CLASS}
        loading={isStarting}
        softDisabled
        onClick={() => void start().then((hasStarted) => hasStarted && onStarted())}
      >
        {t("trial.offer.start")}
      </Button>
    </section>
  );
};

const TrialUnavailable = () => {
  const { t } = useTranslation();
  const plan = planDisplayName(t, TRIAL_PLAN);
  return (
    <section
      aria-label={t("trial.regionLabel", { plan })}
      data-testid="trial-banner"
      data-trial="unavailable"
      className={clsx(BANNER_CLASS, "border-[var(--color-border)] bg-elevated")}
    >
      <p className="flex items-start gap-2 text-sm text-content-secondary">
        <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{t("trial.unavailable", { plan })}</span>
      </p>
    </section>
  );
};

/**
 * The own 14-day Start trial, in the app layout: days left and "Buy Start" while it runs,
 * the start offer for an account that may still have it, and a plain note when a start is
 * refused right now. Nothing for an unknown status or an account with nothing to offer.
 */
export const TrialBanner = ({ showOffer, showPurchase }: TrialBannerProps) => {
  const { status } = useSubscription();
  const [hasJustStarted, setHasJustStarted] = useState(false);
  const markStarted = useCallback(() => setHasJustStarted(true), []);
  const clearJustStarted = useCallback(() => setHasJustStarted(false), []);
  if (isTrialActive(status))
    return (
      <ActiveTrial
        endsAt={status.trial.endsAt}
        showPurchase={showPurchase}
        focusOnMount={hasJustStarted}
        onFocused={clearJustStarted}
      />
    );
  if (!showOffer) return null;
  if (status?.trial?.status === "available") return <TrialOffer onStarted={markStarted} />;
  if (status?.trial?.status === "unavailable") return <TrialUnavailable />;
  return null;
};
