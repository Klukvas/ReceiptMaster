import { Link } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import { SUPPORT_EMAIL } from "../../lib/support";
import { useGoogleSignInFlags } from "./google-config";
import { offerLoginPrefill } from "./login-prefill";

const LINK_CLASS =
  "font-medium text-accent-base hover:text-accent-base-hover transition-colors duration-200";

const PRIMARY_LINK_CLASS =
  "inline-flex w-full min-h-11 items-center justify-center rounded-[var(--radius,10px)] bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white hover:bg-[var(--color-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-2 transition-colors";

/**
 * GOOGLE_ACCOUNT_EXISTS: the email already has a password account, which is never linked
 * silently. The way on is the password sign-in, then "Connect Google" in Profile. The sign-in
 * form opens with the email the refusal carried, handed over in memory so it never enters the URL.
 */
export const GoogleAccountExists = ({ email }: { email?: string }) => {
  const { t } = useTranslation();
  const { emailLive, loaded } = useGoogleSignInFlags();

  return (
    <div className="space-y-6" data-testid="google-account-exists">
      <div
        role="alert"
        className="rounded-md border border-[var(--color-border)] bg-elevated p-4 text-sm text-content"
      >
        <p>
          {t(
            "googleSignIn.exists.body",
            "An account with this email already exists and uses a password. Sign in with your password, then connect Google in your profile.",
          )}
        </p>
      </div>
      <Link
        to="/?auth=login"
        onClick={() => offerLoginPrefill(email)}
        className={PRIMARY_LINK_CLASS}
      >
        {t("googleSignIn.exists.signIn", "Sign in with password")}
      </Link>
      {loaded && (
        <p className="text-center text-sm text-content-secondary">
          {emailLive ? (
            <Link to="/forgot-password" className={LINK_CLASS}>
              {t("auth.forgotPassword")}
            </Link>
          ) : (
            <>
              {t(
                "googleSignIn.exists.contactSupport",
                "Forgot your password? Write to us:",
              )}{" "}
              <a href={`mailto:${SUPPORT_EMAIL}`} className={LINK_CLASS}>
                {SUPPORT_EMAIL}
              </a>
            </>
          )}
        </p>
      )}
    </div>
  );
};
