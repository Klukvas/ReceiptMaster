import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { Menu, LogOut } from "lucide-react";
import { clsx } from "clsx";
import { useProfileMatchesSession } from "../../hooks/useBusinessMode";
import { useAuth } from "../../hooks/useAuth";
import { useTranslation } from "../../hooks/useTranslation";
import { useSubscriptionRefreshOnReturn } from "../../hooks/useSubscriptionRefresh";
import { Sidebar } from "./Sidebar";
import { SUPPORT_EMAIL } from "../../lib/support";
import { OfflineBanner } from "./OfflineBanner";
import { usePlanIntentOffer } from "../../hooks/usePlanIntentOffer";
import { ReceiptProgressPanel } from "../receipts/ReceiptProgressPanel";
import { TrialBanner } from "../subscription/TrialBanner";

// 16 px of text wraps to two rows on a phone; 44 px rows keep the links apart for a thumb.
const FOOTER_LINK_CLASS =
  "inline-flex items-center text-xs text-content-tertiary hover:text-content-secondary transition-colors pointer-coarse:min-h-11";

interface LayoutProps {
  children: ReactNode;
}

const MAIN_CONTENT_ID = "main-content";

// The trial start offer and its "unavailable" note stay on the two pages where a plan is
// chosen; a running trial's days left are shown everywhere.
const TRIAL_OFFER_PATHS: readonly string[] = ["/dashboard", "/settings"];

/** The subscription tab's plan cards already sell Start during a trial; one button is enough. */
const showsPlanCards = (pathname: string, search: string): boolean =>
  pathname === "/settings" &&
  new URLSearchParams(search).get("tab") === "subscription";

/**
 * Module-level, not a ref: most routes share one Layout, but some (e.g. /documents) mount
 * their own, and a navigation there must still count as one.
 */
let lastShownPathname: string | null = null;

/**
 * Focuses <main> without leaving it focusable: a permanent tabIndex would let a click on any text
 * inside the page focus <main>, and a dialog opened by that click would then return focus there
 * instead of to the control the user reached it from.
 */
const focusMain = (main: HTMLElement) => {
  main.setAttribute("tabindex", "-1");
  main.addEventListener("blur", () => main.removeAttribute("tabindex"), {
    once: true,
  });
  main.focus({ preventScroll: true });
};

/**
 * After a navigation, focus moves to the new page instead of staying on the sidebar link.
 * It is left alone when a dialog holds it, or when the page already focused one of its fields.
 */
const focusMainAfterNavigation = (main: HTMLElement | null) => {
  if (!main) return;
  const active = document.activeElement;
  const isInDialog =
    active instanceof Element && active.closest('[role="dialog"]') !== null;
  const isInPage = active !== main && main.contains(active);
  if (isInDialog || isInPage || document.querySelector('[aria-modal="true"]'))
    return;
  focusMain(main);
};

export const Layout = (props: LayoutProps) =>
  useProfileMatchesSession() ? <SignedInLayout {...props} /> : null;

const SignedInLayout = ({ children }: LayoutProps) => {
  const { user, logout } = useAuth();
  const { t } = useTranslation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const { pathname, search } = useLocation();
  useSubscriptionRefreshOnReturn();
  const planOffer = usePlanIntentOffer();

  useEffect(() => {
    const previous = lastShownPathname;
    lastShownPathname = pathname;
    // Not on the first page load: that keeps the browser's own focus.
    if (previous !== null && previous !== pathname)
      focusMainAfterNavigation(mainRef.current);
  }, [pathname]);

  return (
    <div className="min-h-screen bg-surface-alt transition-colors duration-200">
      <a
        href={`#${MAIN_CONTENT_ID}`}
        onClick={(event) => {
          // Moving focus is the point; a hash in the URL would only confuse the router.
          event.preventDefault();
          if (mainRef.current) focusMain(mainRef.current);
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-elevated focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-content focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-[var(--color-ring)]"
      >
        {t("common.skipToContent")}
      </a>
      {/* Mobile header */}
      <header className="lg:hidden fixed top-0 left-0 right-0 z-30 bg-elevated/80 pt-[env(safe-area-inset-top)] backdrop-blur-lg border-b border-[var(--color-border)] transition-colors duration-200 motion-reduce:transition-none">
        <div className="flex h-14 items-center justify-between px-4">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label={t("common.openSidebar")}
            aria-expanded={sidebarOpen}
            aria-controls="app-sidebar"
            className="p-2 pointer-coarse:p-3 -ml-2 rounded-lg text-content-tertiary hover:text-content-secondary hover:bg-surface-alt transition-colors duration-150"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="flex items-center gap-2.5">
            <img src="/logo-icon.svg" alt="receiptmaster" className="h-7 w-7" />
            <span className="text-sm font-bold text-content tracking-tight">
              receiptmaster
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-content-tertiary hidden sm:block truncate max-w-[120px]">
              {user?.email}
            </span>
            <button
              onClick={logout}
              className="p-2 pointer-coarse:p-3.5 -mr-2 rounded-lg text-content-tertiary hover:text-danger-base hover:bg-[var(--color-danger-light)] transition-colors duration-150"
              title={t("auth.logout")}
              aria-label={t("auth.logout")}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Sidebar */}
      <Sidebar
        isOpen={sidebarOpen}
        isCollapsed={sidebarCollapsed}
        onToggle={() => setSidebarCollapsed(!sidebarCollapsed)}
        onClose={() => setSidebarOpen(false)}
      />

      {/* Main content */}
      <div
        className={clsx(
          "min-h-screen flex flex-col transition-all duration-300 motion-reduce:transition-none",
          sidebarCollapsed ? "lg:pl-[68px]" : "lg:pl-[260px]",
        )}
      >
        <main
          ref={mainRef}
          id={MAIN_CONTENT_ID}
          className="flex-1 py-6 pt-[calc(5rem+env(safe-area-inset-top))] lg:pt-6 pb-8 focus:outline-none"
        >
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <OfflineBanner />
            <TrialBanner
              showOffer={TRIAL_OFFER_PATHS.includes(pathname)}
              showPurchase={!showsPlanCards(pathname, search)}
            />
            {pathname === "/dashboard" && planOffer.banner}
            {children}
          </div>
        </main>
        {/* Footer */}
        <footer className="border-t border-[var(--color-border)] py-6">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4">
              <p className="text-xs text-content-tertiary">
                &copy; {new Date().getFullYear()} receiptmaster.org
              </p>
              <nav aria-label={t("navigation.legalLinks")} className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
                <Link
                  to="/terms"
                  className={FOOTER_LINK_CLASS}
                >
                  {t("landing.footer.terms")}
                </Link>
                <Link
                  to="/privacy"
                  className={FOOTER_LINK_CLASS}
                >
                  {t("landing.footer.privacy")}
                </Link>
                <Link
                  to="/refund-policy"
                  className={FOOTER_LINK_CLASS}
                >
                  {t("landing.footer.refundPolicy")}
                </Link>
                <Link
                  to="/cookie-policy"
                  className={FOOTER_LINK_CLASS}
                >
                  {t("landing.footer.cookiePolicy")}
                </Link>
                <a
                  href={`mailto:${SUPPORT_EMAIL}`}
                  className={FOOTER_LINK_CLASS}
                >
                  {t("landing.footer.contact")}
                </a>
              </nav>
            </div>
          </div>
        </footer>

        {planOffer.modal}
        <ReceiptProgressPanel onDocumentCompleted={planOffer.show} />
      </div>
    </div>
  );
};
