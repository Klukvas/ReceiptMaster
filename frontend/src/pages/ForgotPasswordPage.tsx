import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AuthPageLayout } from "../components/auth/AuthPageLayout";
import { authInputClass } from "../components/auth/auth-input-class";
import { ErrorAlert } from "../components/auth/ErrorAlert";
import { Button } from "../components/ui/Button";
import { FieldError } from "../components/ui/FieldError";
import { useFieldErrors } from "../hooks/useFieldErrors";
import { useFocusFirstField } from "../hooks/useFocusFirstField";
import { useTranslation } from "../hooks/useTranslation";
import { authApi } from "../lib/api";
import { currentApiLocale } from "../lib/api-locale";
import { parseApiError } from "../lib/api-errors";
import { validateEmailOnly } from "../lib/auth-validation";
import { SUPPORT_EMAIL } from "../lib/support";

const LINK_CLASS =
  "font-medium text-accent-base hover:text-accent-base-hover transition-colors duration-200";

export const ForgotPasswordPage: React.FC = () => {
  const { t } = useTranslation();
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // Synchronous guard: state updates land after a second click in the same task.
  const inFlight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useFocusFirstField<HTMLFormElement>(sentTo === null);
  const { errors, clearField, showErrors, messageFor } = useFieldErrors(t);

  useEffect(() => {
    if (sentTo !== null) headingRef.current?.focus();
  }, [sentTo]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (inFlight.current) return;
    if (!showErrors(validateEmailOnly(email))) return;
    inFlight.current = true;
    setIsLoading(true);
    const trimmedEmail = email.trim();
    try {
      // The answer is the same whether or not the account exists; so is what we show.
      await authApi.requestPasswordReset({
        email: trimmedEmail,
        locale: currentApiLocale(),
      });
      setSentTo(trimmedEmail);
    } catch (err: unknown) {
      setError(parseApiError(err).message);
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  };

  if (sentTo !== null) {
    return (
      <AuthPageLayout
        title={t("auth.resetLinkSentTitle")}
        path="/forgot-password"
        headingRef={headingRef}
      >
        <div className="space-y-4 text-center" role="status">
          <p className="text-sm text-content">
            {t("auth.resetLinkSentBody", { email: sentTo })}
          </p>
          <p className="text-sm text-content-secondary">
            {t("auth.resetLinkSentHelp", { supportEmail: SUPPORT_EMAIL })}
          </p>
          <Link to="/?auth=login" className={`${LINK_CLASS} text-sm`}>
            {t("auth.backToLogin")}
          </Link>
        </div>
      </AuthPageLayout>
    );
  }

  return (
    <AuthPageLayout
      title={t("auth.forgotPasswordTitle")}
      formStage="forgot"
      subtitle={t("auth.forgotPasswordSubtitle")}
      path="/forgot-password"
    >
      <form
        ref={formRef}
        className="space-y-6"
        onSubmit={handleSubmit}
        noValidate
      >
        <div>
          <label
            htmlFor="email"
            className="block text-sm font-medium text-content-secondary mb-2"
          >
            {t("auth.email")}
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? "email-error" : undefined}
            className={authInputClass(Boolean(errors.email))}
            placeholder={t("auth.email")}
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              clearField("email");
              setError("");
            }}
          />
          <FieldError id="email-error" message={messageFor("email")} />
        </div>

        {error && <ErrorAlert message={error} />}

        <Button type="submit" className="w-full" disabled={isLoading}>
          {isLoading ? t("common.loading") : t("auth.sendResetLink")}
        </Button>

        <div className="text-center">
          <Link to="/?auth=login" className={`${LINK_CLASS} text-sm`}>
            {t("auth.backToLogin")}
          </Link>
        </div>
      </form>
    </AuthPageLayout>
  );
};
