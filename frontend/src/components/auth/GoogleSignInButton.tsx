import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { currentApiLocale } from "../../lib/api-locale";
import { googleSignInStartUrl } from "../../lib/api";
import { Button } from "../ui/Button";
import { GoogleLogo } from "./GoogleLogo";
import { useGoogleSignInFlags } from "./google-config";

/**
 * "or" divider plus "Continue with Google", under a sign-in or sign-up form. Renders nothing
 * while Google sign-in is dormant or its flag is still loading, so the form never jumps.
 */
export const GoogleSignInButton = () => {
  const { t } = useTranslation();
  const { googleSignIn } = useGoogleSignInFlags();
  // The page unloads on its own; this only stops a second click from starting a second flow.
  const [isLeaving, setIsLeaving] = useState(false);

  if (!googleSignIn) return null;

  const start = () => {
    if (isLeaving) return;
    setIsLeaving(true);
    window.location.assign(googleSignInStartUrl(currentApiLocale()));
  };

  return (
    <div className="space-y-4" data-testid="google-sign-in">
      <div className="flex items-center gap-3" aria-hidden="true">
        <span className="h-px flex-1 bg-[var(--color-border)]" />
        <span className="text-xs uppercase text-content-tertiary">
          {t("googleSignIn.divider", "or")}
        </span>
        <span className="h-px flex-1 bg-[var(--color-border)]" />
      </div>
      <Button
        type="button"
        variant="outline"
        className="w-full min-h-11"
        onClick={start}
        aria-busy={isLeaving || undefined}
      >
        <GoogleLogo />
        {t("googleSignIn.button", "Continue with Google")}
      </Button>
    </div>
  );
};
