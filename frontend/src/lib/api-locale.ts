import i18n from "./i18n";
import type { ApiLocale } from "./api-types";

const API_LOCALES: readonly ApiLocale[] = ["uk", "ru", "en"];

/** The interface language as the backend's email locale; anything unexpected falls back to English. */
export function currentApiLocale(): ApiLocale {
  const base = i18n.language?.split("-")[0];
  return API_LOCALES.find((locale) => locale === base) ?? "en";
}
