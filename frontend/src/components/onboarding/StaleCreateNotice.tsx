import { Link } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { Button } from "../ui/Button";
import { useCatalogMode } from "../products/useCatalogMode";
import type { StaleTarget } from "./onboarding-entities";

const PAGES: Record<StaleTarget, { path: string; label: string }> = {
  order: { path: "/orders", label: "navigation.orders" },
  recipient: { path: "/recipients", label: "navigation.recipients" },
  product: { path: "/products", label: "navigation.products" },
};

const MESSAGES: Record<StaleTarget, string> = {
  order:
    "We never got an answer to an earlier attempt to save this order, and it is too old to resend safely. It may already exist: check Orders before you start a new one.",
  recipient:
    "We never got an answer to an earlier attempt to save this client, and it is too old to resend safely. It may already exist: check Recipients before you start a new one.",
  product:
    "We never got an answer to an earlier attempt to save this item, and it is too old to resend safely. It may already exist: check Products before you start a new one.",
};

const CLIENT_MESSAGE =
  "We never got an answer to an earlier attempt to save this client, and it is too old to resend safely. It may already exist: check Clients before you start a new one.";

const SERVICE_MESSAGE =
  "We never got an answer to an earlier attempt to save this item, and it is too old to resend safely. It may already exist: check Services before you start a new one.";

type Props = {
  target: StaleTarget;
  disabled?: boolean;
  onStartNew: () => void;
};

/** Stops a replay the server could no longer de-duplicate; starting anew is the person's call. */
export function StaleCreateNotice({ target, disabled, onStartNew }: Props) {
  const { t } = useTranslation();
  const page = PAGES[target];
  // Name the section the way the sidebar does for a service account.
  const mode = useCatalogMode();
  const service = target === "product" && mode === "service";
  // The service-mode sidebar calls Recipients "Clients".
  const client = target === "recipient" && mode === "service";
  const linkLabel = service
    ? "navigation.services"
    : client
      ? "navigation.clients"
      : page.label;
  return (
    <div
      role="alert"
      data-testid="stale-create-notice"
      className="mt-4 space-y-3 rounded-lg bg-[var(--color-danger-light)] p-3 text-sm text-danger-base"
    >
      <p>
        {service
          ? t("services.staleCreate.service", { defaultValue: SERVICE_MESSAGE })
          : client
            ? t("services.staleCreate.client", { defaultValue: CLIENT_MESSAGE })
            : t(`services.staleCreate.${target}`, {
              defaultValue: MESSAGES[target],
            })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Link
          to={page.path}
          className="inline-flex min-h-11 items-center rounded-lg px-3 font-medium underline"
        >
          {t(linkLabel)}
        </Link>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={disabled}
          onClick={onStartNew}
        >
          {t("services.staleCreate.startNew", { defaultValue: "Start new" })}
        </Button>
      </div>
    </div>
  );
}
