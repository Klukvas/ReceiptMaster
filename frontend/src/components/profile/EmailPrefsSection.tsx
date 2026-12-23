import { Loader2 } from "lucide-react";
import { clsx } from "clsx";
import toast from "react-hot-toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "../ui/Button";
import { useTranslation } from "../../hooks/useTranslation";
import { api } from "../../lib/api";

const EMAIL_PREFS_QUERY_KEY = ["email", "preferences"] as const;

type EmailPreferences = { lifecycleOptOut: boolean };

/** Trial reminder emails on or off; failed-payment and security emails cannot be turned off. */
export function EmailPrefsSection() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const preferences = useQuery({
    queryKey: EMAIL_PREFS_QUERY_KEY,
    queryFn: async () =>
      (await api.get<EmailPreferences>("/email/preferences")).data,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const update = useMutation({
    mutationFn: async (next: EmailPreferences) =>
      (await api.patch<EmailPreferences>("/email/preferences", next)).data,
    onSuccess: (saved) => {
      queryClient.setQueryData(EMAIL_PREFS_QUERY_KEY, saved);
      toast.success(
        t(
          saved.lifecycleOptOut
            ? "emailPrefs.trialRemindersOff"
            : "emailPrefs.trialRemindersOn",
        ),
      );
    },
    onError: () => toast.error(t("emailPrefs.saveError")),
  });
  const remindersOn = preferences.data
    ? !preferences.data.lifecycleOptOut
    : false;
  const isBusy = preferences.isLoading || update.isPending;
  const toggleReminders = () => {
    if (isBusy) return;
    update.mutate({ lifecycleOptOut: remindersOn });
  };

  return (
    <div className="mt-6 bg-elevated rounded-lg shadow-sm border border-[var(--color-border)]">
      <div className="px-6 py-4 border-b border-[var(--color-border)]">
        <h3 className="text-lg font-medium text-content">
          {t("emailPrefs.sectionTitle")}
        </h3>
      </div>
      <div className="p-6 space-y-2">
        {preferences.isError ? (
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-danger-base">
              {t("emailPrefs.loadError")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void preferences.refetch()}
            >
              {t("emailPrefs.retry")}
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-4">
            <span
              id="email-trial-reminders-label"
              className="text-sm font-medium text-content"
            >
              {t("emailPrefs.trialRemindersLabel")}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={remindersOn}
              aria-labelledby="email-trial-reminders-label"
              aria-describedby="email-trial-reminders-hint"
              // aria-disabled rather than disabled: a disabled button drops keyboard focus to
              // <body> mid-save (same approach as Button's softDisabled).
              aria-disabled={isBusy}
              aria-busy={isBusy}
              onClick={toggleReminders}
              className={clsx(
                "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full pointer-coarse:after:absolute pointer-coarse:after:-inset-y-2 pointer-coarse:after:inset-x-0 pointer-coarse:after:content-[''] transition-colors duration-300 focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)] focus:ring-offset-2 aria-disabled:pointer-events-none aria-disabled:opacity-50",
                remindersOn
                  ? "bg-accent-base"
                  : "border border-[var(--color-border-hover)] bg-surface-alt",
              )}
            >
              <span
                className={clsx(
                  "inline-flex h-5 w-5 transform items-center justify-center rounded-full shadow-lg transition-transform duration-300",
                  remindersOn
                    ? "translate-x-6 bg-elevated"
                    : "translate-x-1 bg-[var(--color-text-tertiary)]",
                )}
              >
                {isBusy && (
                  <Loader2 className="h-3 w-3 animate-spin text-content-tertiary" />
                )}
              </span>
            </button>
          </div>
        )}
        <p
          id="email-trial-reminders-hint"
          className="text-xs text-content-tertiary"
        >
          {t("emailPrefs.trialRemindersHint")}
        </p>
      </div>
    </div>
  );
}
