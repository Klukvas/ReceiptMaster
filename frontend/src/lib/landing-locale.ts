import { languages, type LanguageCode } from "./languages";

export function landingPathFor(lang: LanguageCode) {
  return lang === "en" ? "/" : `/${lang}`;
}

export const LANDING_TARGETS = languages.map(({ code }) => ({
  path: landingPathFor(code),
  lang: code,
}));

export const LANDING_PATHS = LANDING_TARGETS.map(({ path }) => path);

export function landingLangFromPath(pathname: string): LanguageCode | undefined {
  return LANDING_TARGETS.find(({ path }) => path === pathname)?.lang;
}
