import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AuthPageLayout } from "../components/auth/AuthPageLayout";
import { ErrorAlert } from "../components/auth/ErrorAlert";
import { Button } from "../components/ui/Button";
import { useTranslation } from "../hooks/useTranslation";
import { api } from "../lib/api";
import { removeFragmentFromAddressBar } from "../lib/password-reset-token";

const LINK_CLASS =
  "font-medium text-accent-base hover:text-accent-base-hover transition-colors duration-200";
// The server checks the token; here it is only kept short and free of anything but token characters.
const TOKEN_FRAGMENT = /^#t=([A-Za-z0-9._-]{1,128})$/;

type Stage = "saving" | "done" | "error";

/** The token from a fragment such as "#t=...", or null. Never read from the query string. */
function readUnsubscribeToken(hash: string): string | null {
  return TOKEN_FRAGMENT.exec(hash)?.[1] ?? null;
}

/** While mounted, the page sends no Referer, so the link cannot leak to a site it links to. */
function useNoReferrer(): void {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "referrer";
    meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

/**
 * Target of the "turn off reminders" link in trial emails. Posts the token in the body and
 * shows one neutral answer: the server replies the same for a valid or an invalid link.
 */
export const UnsubscribePage: React.FC = () => {
  const { t } = useTranslation();
  useNoReferrer();
  const [token] = useState(() => readUnsubscribeToken(window.location.hash));
  const [stage, setStage] = useState<Stage>(token ? "saving" : "done");
  const headingRef = useRef<HTMLHeadingElement>(null);
  // StrictMode runs effects twice in development; the link is used once.
  const posted = useRef(false);

  const submit = useCallback(async () => {
    if (!token) return;
    setStage("saving");
    try {
      await api.post("/email/unsubscribe", { token });
      setStage("done");
    } catch {
      setStage("error");
    }
  }, [token]);

  useEffect(() => {
    if (window.location.hash) removeFragmentFromAddressBar();
    if (posted.current) return;
    posted.current = true;
    void submit();
  }, [submit]);

  useEffect(() => {
    if (stage !== "saving") headingRef.current?.focus();
  }, [stage]);

  return (
    <AuthPageLayout
      title={t("emailPrefs.unsubscribeTitle")}
      path="/unsubscribe"
      headingRef={headingRef}
    >
      {stage === "saving" && (
        <p className="text-sm text-content-secondary text-center" role="status">
          {t("emailPrefs.unsubscribeSaving")}
        </p>
      )}
      {stage === "done" && (
        <div className="space-y-4 text-center" role="status">
          <p className="text-sm text-content">
            {t("emailPrefs.unsubscribeDoneBody")}
          </p>
          <p className="text-sm text-content-secondary">
            {t("emailPrefs.unsubscribeDoneHelp")}
          </p>
          <Link to="/profile" className={`${LINK_CLASS} text-sm`}>
            {t("emailPrefs.openProfile")}
          </Link>
        </div>
      )}
      {stage === "error" && (
        <div className="space-y-4">
          <ErrorAlert message={t("emailPrefs.unsubscribeError")} />
          <Button type="button" className="w-full" onClick={() => void submit()}>
            {t("emailPrefs.retry")}
          </Button>
        </div>
      )}
    </AuthPageLayout>
  );
};
