import { EMAIL_LOCALES, type EmailLocale } from "./email.types";

export const DEFAULT_EMAIL_LOCALE: EmailLocale = "en";

export function isEmailLocale(value: unknown): value is EmailLocale {
  return (
    typeof value === "string" &&
    (EMAIL_LOCALES as readonly string[]).includes(value)
  );
}

/** Accepts "uk", "uk-UA", "RU_ru" and the like; anything else falls back. */
export function resolveEmailLocale(
  value: unknown,
  fallback: EmailLocale = DEFAULT_EMAIL_LOCALE,
): EmailLocale {
  if (typeof value !== "string") return fallback;
  const [language] = value.trim().toLowerCase().split(/[-_]/);
  return isEmailLocale(language) ? language : fallback;
}
