// The four legal pages follow the interface language (en/ru/uk) and fall back
// to English for any other language. The translations are unreviewed, so this
// also pins what must never drift between them: the section structure, links,
// and the operator's identity.

import {
  BASE_URL,
  createState,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { run as checkAttribution } from "./attribution.spec.mjs";
import { Results } from "./support/runner.mjs";

const VIEWPORT = { width: 1024, height: 768 };
const PAGES = [
  { path: "/terms", title: { en: "Terms of Service", ru: "Условия", uk: "Умови" } },
  { path: "/privacy", title: { en: "Privacy Policy", ru: "конфиденциальности", uk: "конфіденційності" } },
  { path: "/refund-policy", title: { en: "Refund Policy", ru: "возврата", uk: "повернення" } },
  { path: "/cookie-policy", title: { en: "Cookie Policy", ru: "cookie", uk: "cookie" } },
];
const LANGUAGES = ["en", "ru", "uk"];
const SELF_HOSTED_FONTS = {
  en: "load their fonts from our own server",
  ru: "загружают шрифты с нашего собственного сервера",
  uk: "завантажують шрифти з нашого власного сервера",
};
const PRIVACY_ADDITIONS = {
  en: ["trial-ending reminder", "unsubscribe link", "Failed-payment notices cannot be switched off"],
  ru: ["Напоминание об окончании пробного периода", "ссылке для отписки", "нельзя отключить"],
  uk: ["Нагадування про завершення пробного періоду", "посиланням для відписки", "не можна вимкнути"],
};
const TRIAL_CLAUSE = {
  en: ["14-day trial of the Start", "No payment card is required", "returns to the Free plan automatically"],
  ru: ["14-дневный пробный период тарифа Start", "Платежная карта не требуется", "автоматически возвращается на тариф Free"],
  uk: ["14-денний пробний період тарифу Start", "Платіжна картка не потрібна", "автоматично повертається на тариф Free"],
};
// Consent-based ad pixels and Google sign-in: every new section stays marked as dormant.
const AD_PIXELS = {
  en: { both: ["disabled until we announce activation", "joint controller", "independent controller",
    "Meta Platforms Ireland", "Cookie settings", "withdraw"],
  privacy: ["identity provider", "\"sub\"", "6(1)(a)", "Data Privacy Framework"], cookie: ["Reject"] },
  ru: { both: ["до объявления о запуске", "совместн", "независим",
    "Meta Platforms Ireland", "Настройк", "отозвать"],
  privacy: ["поставщиком идентификации", "«sub»", "6(1)(a)", "Data Privacy Framework"], cookie: ["Отклонить"] },
  uk: { both: ["до оголошення про запуск", "спільн", "незалежн",
    "Meta Platforms Ireland", "Налаштуван", "відкликати"],
  privacy: ["постачальник ідентифікації", "«sub»", "6(1)(a)", "Data Privacy Framework"], cookie: ["Відхилити"] },
};
const PIXEL_COOKIES = ["_fbp", "_ga", "_gcl_au"];
// Google sign-in sets one first-party, strictly-necessary cookie once activated.
const GOOGLE_BINDING_COOKIE = "rm_google_binding";
const STRICTLY_NECESSARY = { en: "strictly necessary", ru: "строго необходим", uk: "суворо необхідн" };

const CYRILLIC = /[Ѐ-ӿ]/g;
const UKRAINIAN_ONLY = /[іїєґІЇЄҐ]/g;
const RUSSIAN_ONLY = /[ыэъёЫЭЪЁ]/g;
const count = (text, pattern) => (text.match(pattern) ?? []).length;

const readPage = async (page, path, language) => {
  await page.goto(`${BASE_URL}${path}`);
  await page.locator("h1").waitFor();
  return page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      heading: main.querySelector("h1").textContent,
      docTitle: document.title,
      htmlLang: document.documentElement.lang,
      text: main.innerText,
      // All tables: the cookie policy has a strictly-necessary cookie table before the providers one.
      providers: [...main.querySelectorAll("table")].map((table) => table.innerText).join("\n"),
      updated: main.querySelector("p")?.innerText,
      structure: {
        h2: main.querySelectorAll("h2").length,
        h3: main.querySelectorAll("h3").length,
        li: main.querySelectorAll("li").length,
        tr: main.querySelectorAll("tr").length,
        p: main.querySelectorAll("p").length,
      },
      hrefs: [...main.querySelectorAll("a")].map((a) => a.getAttribute("href")),
      footerLinks: [...document.querySelectorAll("footer a")].map(
        (a) => a.textContent,
      ),
    };
  });
};

const withLanguage = (language, run) =>
  withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(8000);
    await installApiMocks(page, createState());
    await page.addInitScript(
      (lng) => localStorage.setItem("i18nextLng", lng),
      language,
    );
    return run(page);
  });

export const run = async () => {
  const results = new Results("legal pages");
  const byPage = new Map();

  for (const language of [...LANGUAGES, "de"]) {
    await withLanguage(language, async (page) => {
      for (const { path, title } of PAGES) {
        const shown = await readPage(page, path, language);
        const expected = language === "de" ? "en" : language;
        const label = `${language} ${path}`;
        const cyrillic = count(shown.text, CYRILLIC);
        if (path === "/privacy" || path === "/cookie-policy") {
          const dormant = {
            en: "Signup attribution is disabled",
            ru: "Определение источника регистрации отключено",
            uk: "Визначення джерела реєстрації вимкнено",
          };
          results.check(
            label + " discloses dormant attribution, expiry, legal basis and notice",
            [dormant[expected], "localStorage", "90", "6(1)(f)", "30"].every(
              (term) => shown.text.includes(term),
            ) && /23.*2026/.test(shown.updated),
            shown.updated,
          );
          results.check(
            label + " lists analytics, diagnostics, alerts and pending mail processors",
            ["Cloudflare Web Analytics", "Sentry", "Telegram", "Resend", "Brevo"].every(
              (term) => shown.providers.includes(term),
            ),
            shown.providers,
          );
          const pixelTerms = [
            ...AD_PIXELS[expected].both,
            ...PIXEL_COOKIES,
            ...(path === "/privacy" ? AD_PIXELS[expected].privacy : [...AD_PIXELS[expected].cookie, "rm.consent.v1"]),
          ];
          results.check(
            label + " discloses dormant consent-based Meta (joint) and Google (independent) pixels, cookies and withdrawal",
            pixelTerms.every((term) => shown.text.includes(term)),
            pixelTerms.filter((term) => !shown.text.includes(term)).join(", "),
          );
          results.check(
            label + " lists Meta and Google next to the existing processors",
            ["Meta Platforms Ireland", "Google Ireland"].every((term) => shown.providers.includes(term)),
            shown.providers,
          );
          results.check(
            label + " names no Google Fonts and says fonts are self-hosted",
            !/Google Fonts|googleapis|gstatic/i.test(shown.text) &&
              (path === "/privacy" || shown.text.includes(SELF_HOSTED_FONTS[expected])),
            shown.text.match(/.{0,80}Google.{0,80}/)?.[0],
          );
        }
        if (path === "/cookie-policy") {
          results.check(
            label + " lists the dormant strictly-necessary Google sign-in cookie in a table",
            shown.providers.includes(GOOGLE_BINDING_COOKIE) &&
              shown.text.includes(STRICTLY_NECESSARY[expected]),
            shown.providers,
          );
        }
        if (path === "/privacy") {
          results.check(
            label + " names the Google sign-in cookie",
            shown.text.includes(GOOGLE_BINDING_COOKIE),
          );
          results.check(
            label + " discloses service emails, the delivery log and trial IP hashing",
            [
              ...PRIVACY_ADDITIONS[expected],
              "email_deliveries",
              "HMAC",
              "24",
              "6(1)(b)",
            ].every((term) => shown.text.includes(term)),
          );
        }
        if (path === "/terms") {
          results.check(
            label + " has the trial clause and is dated 23 December 2026",
            TRIAL_CLAUSE[expected].every((term) => shown.text.includes(term)) &&
              /23.*2026/.test(shown.updated),
            shown.updated,
          );
        }

        results.check(
          `${label}: heading and tab title are in ${expected}`,
          shown.heading.includes(title[expected]) &&
            shown.docTitle.includes(title[expected]),
          `${shown.heading} | ${shown.docTitle}`,
        );
        results.check(
          `${label}: body is ${expected === "en" ? "English (no Cyrillic)" : "mostly Cyrillic"}`,
          expected === "en" ? cyrillic === 0 : cyrillic > shown.text.length / 3,
          `${cyrillic} Cyrillic characters of ${shown.text.length}`,
        );
        if (expected === "ru")
          results.check(
            `${label}: Russian, not Ukrainian`,
            count(shown.text, UKRAINIAN_ONLY) === 0,
            "found Ukrainian-only letters",
          );
        if (expected === "uk")
          results.check(
            `${label}: Ukrainian, not Russian`,
            count(shown.text, UKRAINIAN_ONLY) > 20 &&
              count(shown.text, RUSSIAN_ONLY) === 0,
            "found Russian-only letters or no Ukrainian ones",
          );
        results.check(
          `${label}: <html lang> is ${expected}`,
          shown.htmlLang === expected,
          shown.htmlLang,
        );
        results.check(
          `${label}: dated 2026 and names the operator`,
          /2026/.test(shown.text) && /Pavlenko Andrii Volodymyrovych/.test(shown.text),
          shown.text.slice(0, 200),
        );
        results.check(
          `${label}: footer links to the four policies in ${expected}`,
          shown.footerLinks.length === 4 &&
            (expected === "en"
              ? shown.footerLinks.every((text) => count(text, CYRILLIC) === 0)
              : shown.footerLinks.every((text) => count(text, CYRILLIC) > 0 || /cookie/i.test(text))),
          shown.footerLinks.join(" | "),
        );
        byPage.set(`${path}:${language}`, shown);
      }
    });
  }

  for (const { path } of PAGES) {
    const english = byPage.get(`${path}:en`);
    for (const language of ["ru", "uk", "de"]) {
      const other = byPage.get(`${path}:${language}`);
      results.check(
        `${language} ${path}: same sections, lists, tables and links as English`,
        JSON.stringify(other.structure) === JSON.stringify(english.structure) &&
          JSON.stringify(other.hrefs) === JSON.stringify(english.hrefs),
        `${JSON.stringify(other.structure)} vs ${JSON.stringify(english.structure)}`,
      );
    }
  }
  // The runner has a fixed suite list. Exercise the policies’ browser behavior here too.
  await checkAttribution(results);
  return results;
};
