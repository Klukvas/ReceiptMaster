import { languages, type LanguageCode } from "./languages";

export function landingPathFor(lang: LanguageCode) {
  return lang === "en" ? "/" : `/${lang}`;
}

// These UTM values mirror the PDF campaign in backend attribution.ts.
export function shareAttributionLink(language: string) {
  const locale = languages.find(({ code }) => code === language)?.code ?? "en";
  return `${landingPathFor(locale)}?auth=register&utm_source=receiptmaster&utm_medium=share_page&utm_campaign=made_with`;
}

export const LANDING_TARGETS = languages.map(({ code }) => ({
  path: landingPathFor(code),
  lang: code,
}));

export const LANDING_PATHS = LANDING_TARGETS.map(({ path }) => path);

export function landingLangFromPath(pathname: string): LanguageCode | undefined {
  return LANDING_TARGETS.find(({ path }) => path === pathname)?.lang;
}
