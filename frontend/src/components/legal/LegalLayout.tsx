import React, { useMemo } from "react";
import { NavLink, Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "../../hooks/useTranslation";
import { LanguageSwitcher } from "../ui/LanguageSwitcher";
import { ThemeToggle } from "../ui/ThemeToggle";

interface LegalLayoutProps {
  title: string;
  /** A calendar date: `new Date("YYYY-MM-DD")`, i.e. midnight UTC of that day. */
  lastUpdated: Date;
  children: React.ReactNode;
}

const titleId = "legal-page-title";

const navLinks = [
  { to: "/terms", labelKey: "legal.nav.terms" },
  { to: "/privacy", labelKey: "legal.nav.privacy" },
  { to: "/refund-policy", labelKey: "legal.nav.refund" },
  { to: "/cookie-policy", labelKey: "legal.nav.cookie" },
] as const;

const DATE_LOCALES = { en: "en-US", ru: "ru-RU", uk: "uk-UA" } as const;

export const LegalLayout: React.FC<LegalLayoutProps> = ({
  title,
  lastUpdated,
  children,
}) => {
  const { t, currentLanguage } = useTranslation();
  const formattedDate = useMemo(
    () =>
      new Intl.DateTimeFormat(DATE_LOCALES[currentLanguage] ?? "en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        // The date is midnight UTC; read in the visitor's zone it is the day before west of UTC.
        timeZone: "UTC",
      }).format(lastUpdated),
    [lastUpdated, currentLanguage],
  );

  return (
    <div className="min-h-screen bg-elevated">
      <header className="border-b border-[var(--color-border)]">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 flex flex-wrap items-center gap-3">
          <Link
            to="/"
            className="flex min-w-0 items-center gap-2 text-sm text-content-tertiary hover:text-content transition-colors pointer-coarse:min-h-11"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <img src="/logo-icon.svg" alt="" className="h-6 w-6" />
            <span className="min-w-0 truncate font-medium">receiptmaster</span>
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <LanguageSwitcher compact />
            <ThemeToggle compact />
          </div>
        </div>
      </header>

      <main
        className="max-w-3xl mx-auto px-4 sm:px-6 py-10"
        aria-labelledby={titleId}
      >
        <h1 id={titleId} className="text-3xl font-bold text-content mb-2 break-words">
          {title}
        </h1>
        <p className="text-sm text-content-tertiary mb-8">
          {t("legal.lastUpdated", { date: formattedDate })}
        </p>

        <div className="prose prose-gray dark:prose-invert max-w-none [overflow-wrap:anywhere] prose-table:[overflow-wrap:normal] prose-headings:font-semibold prose-h2:text-xl prose-h2:mt-8 prose-h2:mb-4 prose-h3:text-lg prose-h3:mt-6 prose-h3:mb-3 prose-p:text-content-secondary dark:prose-p:text-content-tertiary prose-p:leading-relaxed prose-li:text-content-secondary dark:prose-li:text-content-tertiary prose-a:text-accent-base dark:prose-a:text-[var(--color-text-accent)] prose-strong:text-content prose-th:text-content dark:prose-th:text-content prose-td:text-content-secondary dark:prose-td:text-content-tertiary">
          {children}
        </div>
      </main>

      <footer className="border-t border-[var(--color-border)] py-6">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 flex flex-wrap gap-4 text-sm text-content-tertiary">
          {navLinks.map(({ to, labelKey }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `pointer-coarse:inline-block pointer-coarse:py-3 ${isActive ? "text-content font-medium" : "hover:text-content"}`
              }
            >
              {t(labelKey)}
            </NavLink>
          ))}
        </div>
      </footer>
    </div>
  );
};
