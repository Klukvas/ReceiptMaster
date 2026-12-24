import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import {
  getConsent,
  setConsent,
  subscribeConsent,
  subscribeConsentSettings,
  useAdPixelsConfigured,
  usePublicPage,
} from "../../lib/consent";
import "./consent.css";

/**
 * While the banner covers the bottom of the viewport, a focused element scrolls into view
 * above it rather than under it (WCAG 2.4.11).
 */
function useReserveScrollSpace(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingBottom;
    const reserve = () => {
      const covered = Math.max(0, window.innerHeight - element.getBoundingClientRect().top);
      root.style.scrollPaddingBottom = `${Math.ceil(covered)}px`;
    };
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(element);
    window.addEventListener("resize", reserve);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reserve);
      root.style.scrollPaddingBottom = previous;
    };
  }, [ref, active]);
}

/**
 * After a first-visit choice there is no opener to return to, and the banner's removal would drop
 * focus to <body>; the page start takes it instead. The temporary tabindex goes on blur, as in
 * Layout's focusMain, so a later click on page text does not focus <main>.
 */
function focusPageStart() {
  const target = document.querySelector<HTMLElement>("main") ?? document.querySelector<HTMLElement>("h1");
  if (!target) return;
  if (!target.hasAttribute("tabindex")) {
    target.setAttribute("tabindex", "-1");
    target.addEventListener("blur", () => target.removeAttribute("tabindex"), { once: true });
  }
  target.focus({ preventScroll: true });
}

/**
 * Non-modal consent banner for the optional advertising pixels. Shown only on public pages,
 * while a pixel id is configured and the visitor has not decided, or when "Cookie settings"
 * re-opens it.
 * Accept and Reject look exactly alike: neither choice is nudged.
 */
export function ConsentBanner() {
  const { t } = useTranslation();
  const configured = useAdPixelsConfigured();
  const isPublicPage = usePublicPage();
  const [choice, setChoice] = useState(getConsent);
  const [reopened, setReopened] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<Element | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => subscribeConsent(() => setChoice(getConsent())), []);
  useEffect(() => subscribeConsentSettings(() => {
    openerRef.current = document.activeElement;
    setReopened(true);
  }), []);

  const visible = configured && isPublicPage && (choice === null || reopened);

  // Leaving the public pages closes a re-opened banner; it does not come back on its own.
  useEffect(() => {
    if (!isPublicPage) setReopened(false);
  }, [isPublicPage]);

  useReserveScrollSpace(dialogRef, visible);

  // Focus moves only when the visitor asked for the dialog; a first visit keeps its focus.
  useEffect(() => {
    if (visible && reopened) dialogRef.current?.focus();
  }, [visible, reopened]);

  if (!visible) return null;

  const close = () => {
    setReopened(false);
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    else focusPageStart();
  };

  const choose = (ads: boolean) => {
    close();
    setConsent(ads);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && reopened && choice !== null) {
      event.stopPropagation();
      close();
    }
  };

  return (
    <div
      ref={dialogRef}
      className="consent-banner"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <h2 id={titleId} className="consent-banner__title">
        {t("consent.title", { defaultValue: "Advertising cookies" })}
      </h2>
      <p id={bodyId} className="consent-banner__body">
        {t("consent.body", {
          defaultValue:
            "With your permission, Meta Pixel and Google tag measure visits to our public pages so we can see which ads work. They are never loaded inside your account. You can change your choice at any time under Cookie settings at the bottom of the page.",
        })}
      </p>
      <p className="consent-banner__links">
        <a href="/privacy">{t("consent.learnMore", { defaultValue: "Privacy Policy" })}</a>
        <a href="/cookie-policy">{t("consent.cookiePolicy", { defaultValue: "Cookie Policy" })}</a>
      </p>
      <div
        className="consent-banner__actions"
        role="group"
        aria-label={t("consent.settingsLabel", { defaultValue: "Cookie settings" })}
      >
        <button
          type="button"
          className="consent-banner__button"
          aria-pressed={choice?.ads === true}
          onClick={() => choose(true)}
        >
          {t("consent.accept", { defaultValue: "Accept" })}
        </button>
        <button
          type="button"
          className="consent-banner__button"
          aria-pressed={choice?.ads === false}
          onClick={() => choose(false)}
        >
          {t("consent.reject", { defaultValue: "Reject" })}
        </button>
      </div>
    </div>
  );
}
