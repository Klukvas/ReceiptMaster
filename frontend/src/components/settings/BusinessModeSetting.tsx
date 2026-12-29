import { useEffect, useRef, useState } from "react";
import { BriefcaseBusiness } from "lucide-react";
import { useIsMutating } from "@tanstack/react-query";
import { useBusinessMode } from "../../hooks/useBusinessMode";
import { useTranslation } from "../../hooks/useTranslation";
import { useCatalogModeState } from "../products/useCatalogMode";
import { Button } from "../ui/Button";
import { SettingsSection } from "./SettingsSection";

export function BusinessModeSetting() {
  const { t } = useTranslation();
  const { setMode } = useBusinessMode();
  // Only a mode the server reported: a failed first read must not show Goods checked.
  const { mode, failed: loadFailed, retrying, retry } = useCatalogModeState();
  const isLoading = !mode;
  const [failed, setFailed] = useState(false);
  const pending = useIsMutating({ mutationKey: ["business-mode"] }) > 0;
  const title = t("settings.businessMode.title", "Business mode");
  const group = useRef<HTMLFieldSetElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (pending || !restoreFocus.current) return;
    restoreFocus.current = false;
    // Disabling the fieldset blurs its radio. Respect a move to another control.
    if (document.activeElement === document.body)
      group.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
  }, [pending]);

  async function change(next: "goods" | "service") {
    if (pending || next === mode) return;
    restoreFocus.current = !!group.current?.contains(document.activeElement);
    setFailed(false);
    try {
      await setMode(next);
    } catch {
      setFailed(true);
    }
  }

  return (
    <SettingsSection
      title={title}
      icon={<BriefcaseBusiness className="h-4 w-4" aria-hidden />}
      description={t(
        "settings.businessMode.description",
        "Switching modes does not change existing products.",
      )}
    >
      <fieldset
        ref={group}
        aria-label={title}
        aria-busy={pending || isLoading}
        disabled={pending || isLoading}
        className="flex flex-wrap items-center gap-x-6 disabled:opacity-60"
      >
        {(["goods", "service"] as const).map((value) => (
          <label
            key={value}
            className="inline-flex min-h-11 items-center gap-2 text-sm text-content"
          >
            <input
              type="radio"
              name="business-mode"
              value={value}
              checked={mode === value}
              onChange={() => void change(value)}
              className="h-4 w-4 accent-accent-base"
            />
            {value === "goods"
              ? t("settings.businessMode.goods", "Goods")
              : t("navigation.services", "Services")}
          </label>
        ))}
      </fieldset>
      {/* Same bordered neutral panel as SettingsLoadError (auto-receipt, same tab). */}
      {loadFailed && (
        <div
          role="alert"
          className="mt-4 space-y-2 rounded-lg border border-[var(--color-border)] p-4"
        >
          <p>
            {t(
              "settings.businessMode.loadFailed",
              "Could not load business mode.",
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            loading={retrying}
            onClick={retry}
          >
            {t("common.retry", "Retry")}
          </Button>
        </div>
      )}
      {pending && (
        <p role="status" className="text-sm text-content-secondary">
          {t("common.saving", "Saving...")}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-danger-base">
          {t(
            "settings.businessMode.error",
            "Could not save business mode. Try again.",
          )}
        </p>
      )}
    </SettingsSection>
  );
}
