import React, { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AuthPageLayout } from "../components/auth/AuthPageLayout";
import { authInputClass } from "../components/auth/auth-input-class";
import { ErrorAlert } from "../components/auth/ErrorAlert";
import { PasswordBytesHint } from "../components/auth/PasswordBytesHint";
import { PasswordToggleButton } from "../components/auth/PasswordToggleButton";
import { Button } from "../components/ui/Button";
import { FieldError } from "../components/ui/FieldError";
import { useFieldErrors } from "../hooks/useFieldErrors";
import { useFocusFirstField } from "../hooks/useFocusFirstField";
import { useTranslation } from "../hooks/useTranslation";
import { authApi } from "../lib/api";
import { ErrorCode, parseApiError } from "../lib/api-errors";
import type { AuthField } from "../lib/auth-validation";
import { validateNewPassword } from "../lib/auth-validation";
import {
  readResetToken,
  removeFragmentFromAddressBar,
} from "../lib/password-reset-token";

type Stage = "form" | "success" | "invalid";

const LINK_CLASS =
  "font-medium text-accent-base hover:text-accent-base-hover transition-colors duration-200";

export const ResetPasswordPage: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // Read once and kept only here: the fragment is removed from the address bar right after mount.
  const [token, setToken] = useState(() =>
    readResetToken(window.location.hash),
  );
  const [stage, setStage] = useState<Stage>(token ? "form" : "invalid");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  // Synchronous guard: state updates land after a second click in the same task.
  const inFlight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const formRef = useFocusFirstField<HTMLFormElement>(stage === "form");
  const { errors, clearField, showErrors, messageFor } = useFieldErrors(t);

  useEffect(() => {
    removeFragmentFromAddressBar();
  }, []);

  // Only a change of state moves focus; the first render keeps the browser's default.
  const shownStage = useRef(stage);
  useEffect(() => {
    if (shownStage.current === stage) return;
    shownStage.current = stage;
    headingRef.current?.focus();
  }, [stage]);

  const borderError = (field: AuthField) => Boolean(errors[field]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (inFlight.current || !token) return;
    if (!showErrors(validateNewPassword({ password, confirmPassword }))) return;
    inFlight.current = true;
    setIsLoading(true);
    try {
      await authApi.confirmPasswordReset({ token, password });
      setToken(null);
      setPassword("");
      setConfirmPassword("");
      setStage("success");
    } catch (err: unknown) {
      const { code, message } = parseApiError(err);
      if (code === ErrorCode.PASSWORD_RESET_TOKEN_INVALID) {
        setToken(null);
        setStage("invalid");
      } else {
        // Includes 503 PASSWORD_RESET_UNAVAILABLE: the link was not consumed, so keep the token and the form.
        setError(message);
      }
    } finally {
      inFlight.current = false;
      setIsLoading(false);
    }
  };

  if (stage === "success") {
    return (
      <AuthPageLayout
        title={t("auth.resetSuccessTitle")}
        path="/reset-password"
        headingRef={headingRef}
      >
        <div className="space-y-6 text-center" role="status">
          <p className="text-sm text-content-secondary">
            {t("auth.resetSuccessBody")}
          </p>
          <Button
            type="button"
            className="w-full"
            onClick={() => navigate("/?auth=login")}
          >
            {t("auth.login")}
          </Button>
        </div>
      </AuthPageLayout>
    );
  }

  if (stage === "invalid") {
    return (
      <AuthPageLayout
        title={t("auth.resetInvalidTitle")}
        path="/reset-password"
        headingRef={headingRef}
      >
        <div className="space-y-6 text-center">
          <p className="text-sm text-content-secondary">
            {t("auth.resetInvalidBody")}
          </p>
          <Button
            type="button"
            className="w-full"
            onClick={() => navigate("/forgot-password")}
          >
            {t("auth.requestNewLink")}
          </Button>
          <Link to="/?auth=login" className={`${LINK_CLASS} text-sm`}>
            {t("auth.backToLogin")}
          </Link>
        </div>
      </AuthPageLayout>
    );
  }

  return (
    <AuthPageLayout
      title={t("auth.resetPasswordTitle")}
      formStage="reset"
      subtitle={t("auth.resetPasswordSubtitle")}
      path="/reset-password"
      headingRef={headingRef}
    >
      <form
        ref={formRef}
        className="space-y-6"
        onSubmit={handleSubmit}
        noValidate
      >
        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-content-secondary mb-2"
          >
            {t("auth.newPassword")}
          </label>
          <div className="relative">
            <input
              id="password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              required
              aria-invalid={errors.password ? true : undefined}
              aria-describedby={
                errors.password
                  ? "password-error password-hint"
                  : "password-hint"
              }
              className={authInputClass(borderError("password"), "pr-11")}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
                clearField("password");
                clearField("confirmPassword");
                setError("");
              }}
            />
            <PasswordToggleButton
              isVisible={showPassword}
              onToggle={() => setShowPassword((previous) => !previous)}
            />
          </div>
          <PasswordBytesHint
            id="password-hint"
            password={password}
            className="text-content-tertiary"
          />
          <FieldError id="password-error" message={messageFor("password")} />
        </div>

        <div>
          <label
            htmlFor="confirmPassword"
            className="block text-sm font-medium text-content-secondary mb-2"
          >
            {t("auth.confirmPassword")}
          </label>
          <div className="relative">
            <input
              id="confirmPassword"
              name="confirmPassword"
              type={showConfirm ? "text" : "password"}
              autoComplete="new-password"
              required
              aria-invalid={errors.confirmPassword ? true : undefined}
              aria-describedby={
                errors.confirmPassword ? "confirmPassword-error" : undefined
              }
              className={authInputClass(
                borderError("confirmPassword"),
                "pr-11",
              )}
              value={confirmPassword}
              onChange={(event) => {
                setConfirmPassword(event.target.value);
                clearField("confirmPassword");
                setError("");
              }}
            />
            <PasswordToggleButton
              isVisible={showConfirm}
              onToggle={() => setShowConfirm((previous) => !previous)}
            />
          </div>
          <FieldError
            id="confirmPassword-error"
            message={messageFor("confirmPassword")}
          />
        </div>

        {error && <ErrorAlert message={error} />}

        <Button type="submit" className="w-full" disabled={isLoading}>
          {isLoading ? t("common.loading") : t("auth.resetPasswordSubmit")}
        </Button>
      </form>
    </AuthPageLayout>
  );
};
