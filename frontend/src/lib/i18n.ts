import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import { landingLangFromPath } from "./landing-locale";

// Import translations
import enTranslations from "../locales/en/translation.json";
import ruTranslations from "../locales/ru/translation.json";
import ukTranslations from "../locales/uk/translation.json";

const resources = {
  en: {
    translation: enTranslations,
  },
  ru: {
    translation: ruTranslations,
  },
  uk: {
    translation: ukTranslations,
  },
};

const detector = new LanguageDetector();
detector.addDetector({
  name: "landingPath",
  lookup() {
    if (typeof window === "undefined" || window.location.pathname === "/") return undefined;
    return landingLangFromPath(window.location.pathname);
  },
});

i18n
  .use(detector)
  .use(initReactI18next)
  .init({
    resources,
    supportedLngs: ["en", "uk", "ru"],
    // Earlier builds cached raw navigator codes ("uk-UA"); match them on the base language,
    // otherwise another navigator entry wins and a Ukrainian user is switched to Russian.
    nonExplicitSupportedLngs: true,
    fallbackLng: "en",
    debug: process.env.NODE_ENV === "development",

    interpolation: {
      escapeValue: false, // React already does escaping
    },

    detection: {
      order: ["landingPath", "localStorage", "navigator", "htmlTag"],
      caches: ["localStorage"],
    },
  });

const syncHtmlLang = (language: string) => {
  // No document while the build prerenders pages; it writes each page's `lang` itself.
  if (typeof document === "undefined") return;
  document.documentElement.lang = language.split("-")[0];
};

// Resources are bundled, so init() completes synchronously and its "initialized"
// event fires before any listener could be attached: set the language directly.
syncHtmlLang(i18n.language);
i18n.on("languageChanged", syncHtmlLang);

export default i18n;
