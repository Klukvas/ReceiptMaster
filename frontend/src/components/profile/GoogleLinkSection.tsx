import React, { useRef, useState } from "react";
import { CheckCircle2, Lock } from "lucide-react";
import { clsx } from "clsx";
import { Button } from "../ui/Button";
import { FieldError } from "../ui/FieldError";
import { GoogleLogo } from "../auth/GoogleLogo";
import { PasswordToggleButton } from "../auth/PasswordToggleButton";
import { useGoogleSignInFlags } from "../auth/google-config";
import type { SignInMethods } from "../auth/google-profile";
import { useTranslation } from "../../hooks/useTranslation";
import { authApi } from "../../lib/api";
import { ErrorCode, parseApiError, translatedApiError } from "../../lib/api-errors";
import { profileError } from "../../lib/profile-errors";
import { SUPPORT_EMAIL } from "../../lib/support";
import { Link } from "react-router-dom";

// The link response is followed with a full navigation; only Google's consent screen qualifies.
const GOOGLE_CONSENT_ORIGIN = "https://accounts.google.com";

const isGoogleConsentUrl = (url: unknown): url is string => {
  if (typeof url !== "string") return false;
  try {
    return new URL(url).origin === GOOGLE_CONSENT_ORIGIN;
  } catch {
    return false;
  }
};

/** Wrong password goes under the field; anything else above the buttons. */
type Refusal = { readonly field?: string; readonly form?: string };

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium text-accent-base hover:text-accent-base-hover transition-colors";

const CARD_CLASS =
  "mt-6 bg-elevated rounded-lg shadow-sm border border-[var(--color-border)]";

/** Profile card: Google connected, or "Connect Google" after re-entering the password. */
export const GoogleLinkSection: React.FC<SignInMethods> = ({
  googleLinked,
  hasPassword,
}) => {
  const { t } = useTranslation();
  const { googleSignIn } = useGoogleSignInFlags();
  // Linked accounts keep seeing their status even if the feature is switched off again.
  if (!googleSignIn && !googleLinked) return null;

  return (
    <section className={CARD_CLASS} aria-labelledby="google-link-title">
      <div className="px-6 py-4 border-b border-[var(--color-border)]">
        <h3 id="google-link-title" className="text-lg font-medium text-content">
          {t("googleSignIn.profile.title", "Google sign-in")}
        </h3>
      </div>
      <div className="p-6">
        {googleLinked ? (
          <p className="flex items-center gap-2 text-sm text-content">
            <CheckCircle2 className="h-5 w-5 text-success-base" aria-hidden="true" />
            {t("googleSignIn.profile.connected", "Google account connected")}
          </p>
        ) : hasPassword ? (
          <ConnectGoogleForm />
        ) : null}
      </div>
    </section>
  );
};

const ConnectGoogleForm: React.FC = () => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [formError, setFormError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // Synchronous guard: state updates land after a second click in the same task.
  const inFlight = useRef(false);

  const close = () => {
    setIsOpen(false);
    setPassword("");
    setShowPassword(false);
    setFieldError("");
    setFormError("");
  };

  const refusalOf = (error: unknown): Refusal => {
    const known = profileError(error);
    if (known?.key === "profile.errors.currentPasswordWrong")
      return { field: t(known.key) };
    if (parseApiError(error).code === ErrorCode.INVALID_CREDENTIALS)
      return { field: t("profile.errors.currentPasswordWrong") };
    return {
      form:
        translatedApiError(error) ??
        t("googleSignIn.profile.linkFailed", "Could not connect Google. Try again."),
    };
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    setFormError("");
    if (!password) {
      setFieldError(t("profile.errors.currentPasswordRequired"));
      document.getElementById("googleLinkPassword")?.focus();
      return;
    }
    inFlight.current = true;
    setIsLoading(true);
    try {
      const { data } = await authApi.googleLink({ currentPassword: password });
      if (!isGoogleConsentUrl(data.url)) throw new Error("Unexpected Google link URL");
      // The page unloads; the form stays busy until then.
      window.location.assign(data.url);
    } catch (error: unknown) {
      const refusal = refusalOf(error);
      setFieldError(refusal.field ?? "");
      setFormError(refusal.form ?? "");
      if (refusal.field) document.getElementById("googleLinkPassword")?.focus();
      inFlight.current = false;
      setIsLoading(false);
    }
  };

  if (!isOpen)
    return (
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-content-secondary">
          {t(
            "googleSignIn.profile.description",
            "Sign in with your Google account as well as your password.",
          )}
        </p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 shrink-0"
          onClick={() => setIsOpen(true)}
        >
          <GoogleLogo />
          {t("googleSignIn.profile.connect", "Connect Google")}
        </Button>
      </div>
    );

  return (
    <form className="space-y-4" noValidate onSubmit={submit}>
      <div>
        <label
          htmlFor="googleLinkPassword"
          className="block text-sm font-medium text-content-secondary mb-2"
        >
          {t("profile.currentPassword")}
        </label>
        <div className="relative">
          <Lock className="absolute left-3 top-1/2 transform -translate-y-1/2 h-5 w-5 text-content-tertiary" />
          <input
            id="googleLinkPassword"
            name="googleLinkPassword"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            autoFocus
            required
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setFieldError("");
            }}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={
              fieldError ? "googleLinkPassword-error googleLinkPassword-hint" : "googleLinkPassword-hint"
            }
            className={clsx(
              "w-full pl-10 pr-10 py-2 border rounded-md shadow-sm bg-elevated text-content focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)]",
              fieldError ? "border-danger-base" : "border-[var(--color-border)] focus:border-accent-base",
            )}
            placeholder={t("profile.currentPassword")}
          />
          <PasswordToggleButton
            isVisible={showPassword}
            onToggle={() => setShowPassword((previous) => !previous)}
          />
        </div>
        <p id="googleLinkPassword-hint" className="mt-1 text-xs text-content-tertiary">
          {t(
            "googleSignIn.profile.passwordHint",
            "Enter your password to confirm it's you. Then choose the Google account with the same email.",
          )}
        </p>
        <FieldError id="googleLinkPassword-error" message={fieldError || undefined} />
      </div>
      {formError && (
        <p role="alert" className="text-sm text-danger-base">
          {formError}
        </p>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" onClick={close} disabled={isLoading}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={isLoading}>
          <GoogleLogo />
          {isLoading ? t("common.loading") : t("googleSignIn.profile.continue", "Continue to Google")}
        </Button>
      </div>
    </form>
  );
};

/**
 * Stands in for "Edit profile" and "Change password" on an account created through Google:
 * both need the current password, which it does not have until a reset sets one.
 */
export const PasswordNotSetNote: React.FC = () => {
  const { t } = useTranslation();
  const { emailLive, loaded } = useGoogleSignInFlags();
  return (
    <div
      role="status"
      className="rounded-md border border-[var(--color-border)] bg-surface-alt p-4 text-sm text-content-secondary space-y-2"
    >
      <p>
        {t(
          "googleSignIn.profile.noPassword",
          "You sign in with Google. To change your email or password, first set a password.",
        )}
      </p>
      {loaded &&
        (emailLive ? (
          <Link to="/forgot-password" className={LINK_CLASS}>
            {t("googleSignIn.profile.setPassword", "Set a password")}
          </Link>
        ) : (
          <p>
            {t("googleSignIn.profile.setPasswordSupport", "To set a password, write to us:")}{" "}
            <a href={`mailto:${SUPPORT_EMAIL}`} className={LINK_CLASS}>
              {SUPPORT_EMAIL}
            </a>
          </p>
        ))}
    </div>
  );
};
