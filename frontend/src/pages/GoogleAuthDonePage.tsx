import React, { useLayoutEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AuthPageLayout } from "../components/auth/AuthPageLayout";
import { ErrorAlert } from "../components/auth/ErrorAlert";
import { GoogleAccountExists } from "../components/auth/GoogleAccountExists";
import {
  completeGoogleSignIn,
  readGoogleDoneFragment,
  type GoogleDoneFragment,
  type GoogleFragmentError,
} from "../components/auth/google-session";
import { accountExistsEmailOf } from "../components/auth/login-prefill";
import { useTranslation } from "../hooks/useTranslation";
import { ErrorCode, parseApiError } from "../lib/api-errors";
import { removeFragmentFromAddressBar } from "../lib/password-reset-token";

type Stage =
  | { readonly kind: "loading" }
  | { readonly kind: "exists"; readonly email: string | undefined }
  | { readonly kind: "error"; readonly message: string };

const LINK_CLASS =
  "font-medium text-accent-base hover:text-accent-base-hover transition-colors duration-200";

const FRAGMENT_ERRORS: Record<
  GoogleFragmentError,
  readonly [key: string, fallback: string]
> = {
  access_denied: [
    "googleSignIn.errors.accessDenied",
    "Google sign-in was cancelled.",
  ],
  invalid_state: [
    "googleSignIn.errors.invalidState",
    "This sign-in link has expired or was opened in another browser. Start again.",
  ],
  google_failed: [
    "googleSignIn.errors.googleFailed",
    "Google sign-in failed. Try again in a moment.",
  ],
  missing: [
    "googleSignIn.errors.missing",
    "This sign-in link is incomplete. Start again from the sign-in page.",
  ],
};

export const GoogleAuthDonePage: React.FC = () => {
  const { t } = useTranslation();
  const fragmentErrorText = (error: GoogleFragmentError): string => {
    const [key, fallback] = FRAGMENT_ERRORS[error];
    return t(key, fallback);
  };
  // Read during the first render, before the fragment is cleared below.
  const [fragment] = useState<GoogleDoneFragment>(() =>
    readGoogleDoneFragment(window.location.hash),
  );
  const [stage, setStage] = useState<Stage>(() =>
    fragment.kind === "code"
      ? { kind: "loading" }
      : { kind: "error", message: fragmentErrorText(fragment.error) },
  );

  // Before paint: the one-time code leaves the address bar (and history) before anything shows.
  useLayoutEffect(() => {
    removeFragmentFromAddressBar();
    if (fragment.kind !== "code") return;
    let active = true;
    completeGoogleSignIn(fragment.code).catch((error: unknown) => {
      if (!active) return;
      const { code, message } = parseApiError(error);
      setStage(
        code === ErrorCode.GOOGLE_ACCOUNT_EXISTS
          ? { kind: "exists", email: accountExistsEmailOf(error) }
          : { kind: "error", message },
      );
    });
    return () => {
      active = false;
    };
  }, [fragment]);

  const title =
    stage.kind === "exists"
      ? t("googleSignIn.exists.title", "You already have an account")
      : t("googleSignIn.done.title", "Signing in with Google");

  return (
    <AuthPageLayout title={title} path="/auth/google/done">
      {stage.kind === "loading" && (
        <p
          role="status"
          aria-live="polite"
          className="text-center text-sm text-content-secondary"
        >
          {t("googleSignIn.loading", "Signing you in…")}
        </p>
      )}
      {stage.kind === "exists" && <GoogleAccountExists email={stage.email} />}
      {stage.kind === "error" && (
        <div className="space-y-6">
          <ErrorAlert message={stage.message} />
          <div className="flex flex-col items-center gap-3 text-sm">
            <Link
              to="/?auth=login"
              className={`${LINK_CLASS} inline-flex min-h-11 items-center`}
            >
              {t("googleSignIn.backToSignIn", "Back to sign in")}
            </Link>
            <Link
              to="/"
              className={`${LINK_CLASS} inline-flex min-h-11 items-center`}
            >
              {t("googleSignIn.backHome", "Go to the home page")}
            </Link>
          </div>
        </div>
      )}
    </AuthPageLayout>
  );
};
