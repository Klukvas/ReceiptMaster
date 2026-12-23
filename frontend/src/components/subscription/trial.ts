import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { subscriptionApi } from "../../lib/subscriptionApi";
import { ErrorCode, parseApiError } from "../../lib/api-errors";
import { useTranslation } from "../../hooks/useTranslation";
import { planDisplayName } from "../../lib/plan-catalog";

const DAY_MS = 24 * 60 * 60 * 1000;
/** From this many days left the banner turns into a reminder. */
export const TRIAL_ENDING_SOON_DAYS = 3;

const localMidnight = (time: number): number => {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
};

/**
 * Calendar days from today to the end date, both in local time, so the count agrees with the
 * end date the banner prints next to it: 0 on the last day and once the trial is over.
 * Rounded, because a day across a DST change is 23 or 25 hours long.
 */
export const trialDaysLeft = (endsAt: string, now = Date.now()): number => {
  const end = Date.parse(endsAt);
  if (!(end > now)) return 0;
  return Math.max(0, Math.round((localMidnight(end) - localMidnight(now)) / DAY_MS));
};

const STATUS_QUERY_KEY = ["subscription", "status"] as const;

/** The refusal the user reads, by the code the server sent. */
const refusalMessageKey = (code: string): string | null => {
  if (code === "TRIAL_UNAVAILABLE") return "trial.errors.unavailable";
  if (code === "TRIAL_NOT_ELIGIBLE") return "trial.errors.notEligible";
  return null;
};

/**
 * `POST /subscription/trial`. The answer is the status after the start, which replaces the
 * cached one so every plan lock opens at once. A refusal reloads the status: the banner then
 * shows why (unavailable right now, or nothing to offer).
 */
export const useStartTrial = () => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [isStarting, setIsStarting] = useState(false);

  /** Resolves true once the trial runs, false when it did not start. */
  const start = async (): Promise<boolean> => {
    if (isStarting) return false;
    setIsStarting(true);
    try {
      queryClient.setQueryData(STATUS_QUERY_KEY, await subscriptionApi.startTrial());
      toast.success(t("trial.started", { plan: planDisplayName(t, "pro") }));
      return true;
    } catch (error) {
      console.error("Starting the trial failed:", error);
      const { code, message } = parseApiError(error);
      const refusalKey = refusalMessageKey(code);
      if (refusalKey) {
        toast.error(t(refusalKey));
        void queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
      } else
        toast.error(
          code === ErrorCode.RATE_LIMITED ? message : t("trial.errors.generic"),
        );
      return false;
    } finally {
      setIsStarting(false);
    }
  };

  return { isStarting, start };
};
