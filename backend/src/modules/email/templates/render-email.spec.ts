import { EmailMessageInvalidError } from "../email.errors";
import { EMAIL_LOCALES, type EmailLocale } from "../email.types";
import { COMMON_COPY, PASSWORD_RESET_COPY, WELCOME_COPY } from "./email-copy";
import { escapeHtml } from "./email-layout";
import { PAYMENT_FAILED_COPY, TRIAL_ENDING_COPY } from "./lifecycle-copy";
import {
  type RenderedEmail,
  renderPaymentFailedEmail,
  renderPasswordResetEmail,
  renderTrialEndingEmail,
  renderWelcomeEmail,
} from "./render-email";

const RESET_URL = "https://app.example.test/reset-password#token=abc_DEF-123";
const APP_URL = "https://app.example.test/";
const PROFILE_URL = "https://app.example.test/profile";
const UNSUBSCRIBE_URL = "https://app.example.test/unsubscribe#t=1.abc.def";
const TRIAL_ENDS_AT = new Date("2027-01-05T10:00:00.000Z");
const PERIOD_ENDS_AT = new Date("2027-01-20T10:00:00.000Z");

type RenderCase = [
  kind: string,
  locale: EmailLocale,
  email: RenderedEmail,
  links: string[],
];

const renderTrialEnding = (locale: EmailLocale): RenderedEmail =>
  renderTrialEndingEmail({
    locale,
    trialEndsAt: TRIAL_ENDS_AT,
    profileUrl: PROFILE_URL,
    unsubscribeUrl: UNSUBSCRIBE_URL,
  });

const renderPaymentFailed = (locale: EmailLocale): RenderedEmail =>
  renderPaymentFailedEmail({
    locale,
    periodEndsAt: PERIOD_ENDS_AT,
    profileUrl: PROFILE_URL,
  });

const renderAll = (): RenderCase[] =>
  EMAIL_LOCALES.flatMap((locale): RenderCase[] => [
    [
      "password_reset",
      locale,
      renderPasswordResetEmail({
        locale,
        resetUrl: RESET_URL,
        expiresInMinutes: 30,
      }),
      [RESET_URL],
    ],
    [
      "welcome",
      locale,
      renderWelcomeEmail({ locale, appUrl: APP_URL }),
      [APP_URL],
    ],
    [
      "trial_ending",
      locale,
      renderTrialEnding(locale),
      [PROFILE_URL, UNSUBSCRIBE_URL],
    ],
    ["payment_failed", locale, renderPaymentFailed(locale), [PROFILE_URL]],
  ]);

const hrefsOf = (html: string): string[] =>
  [...html.matchAll(/href="([^"]*)"/g)].map(([, href]) =>
    href.replace(/&amp;/g, "&"),
  );

describe("email copy", () => {
  it.each([
    ["common", COMMON_COPY],
    ["password reset", PASSWORD_RESET_COPY],
    ["welcome", WELCOME_COPY],
    ["trial ending", TRIAL_ENDING_COPY],
    ["payment failed", PAYMENT_FAILED_COPY],
  ])(
    "has the same %s keys and no blank text in every locale",
    (_name, copy) => {
      const keys = Object.keys(copy.en).sort();
      for (const locale of EMAIL_LOCALES) {
        const entry = copy[locale] as Record<string, unknown>;
        expect(Object.keys(entry).sort()).toEqual(keys);
        for (const value of Object.values(entry))
          if (typeof value === "string") expect(value.trim()).not.toBe("");
      }
    },
  );
});

describe("rendered emails", () => {
  it.each(renderAll())(
    "%s in %s has a one-line subject, an html and a text part, and only the given links",
    (_kind, locale, email, links) => {
      expect(email.subject).toMatch(/\S/);
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.html).toContain(`<html lang="${locale}">`);
      for (const link of links) expect(email.text).toContain(link);
      expect(new Set(hrefsOf(email.html))).toEqual(new Set(links));
      expect(email.text.match(/https?:\/\/\S+/g)).toEqual(links);
    },
  );

  it.each(renderAll())(
    "%s in %s carries no images, tracking or scripts",
    (_kind, _locale, email) => {
      expect(email.html).not.toMatch(/<img|<script|utm_|url\(/i);
    },
  );

  it.each(EMAIL_LOCALES)("states the reset link lifetime in %s", (locale) => {
    const email = renderPasswordResetEmail({
      locale,
      resetUrl: RESET_URL,
      expiresInMinutes: 30,
    });
    expect(email.text).toContain("30");
    expect(email.html).toContain("30");
  });

  it("speaks the singular in English for a one-minute link", () => {
    const email = renderPasswordResetEmail({
      locale: "en",
      resetUrl: RESET_URL,
      expiresInMinutes: 1,
    });
    expect(email.text).toContain("1 minute and");
  });

  it("escapes what it interpolates into the html", () => {
    const hostile = 'https://app.example.test/reset-password#token=a"><b>x</b>';
    const email = renderPasswordResetEmail({
      locale: "uk",
      resetUrl: hostile,
      expiresInMinutes: 30,
    });

    expect(email.html).not.toContain('"><b>');
    expect(email.html).toContain(escapeHtml(hostile));
    expect(hrefsOf(email.html)).toEqual([
      escapeHtml(hostile),
      escapeHtml(hostile),
    ]);
  });

  it.each([
    "javascript:alert(1)",
    "/reset-password#token=abc",
    "mailto:someone@example.test",
    "not a url",
  ])("refuses the link %p", (resetUrl) => {
    expect(() =>
      renderPasswordResetEmail({
        locale: "en",
        resetUrl,
        expiresInMinutes: 30,
      }),
    ).toThrow(EmailMessageInvalidError);
    expect(() =>
      renderWelcomeEmail({ locale: "en", appUrl: resetUrl }),
    ).toThrow(EmailMessageInvalidError);
  });

  it.each([0, -5, 1.5])("refuses a link lifetime of %p minutes", (minutes) => {
    expect(() =>
      renderPasswordResetEmail({
        locale: "en",
        resetUrl: RESET_URL,
        expiresInMinutes: minutes,
      }),
    ).toThrow(EmailMessageInvalidError);
  });
});

/**
 * Lifecycle emails are service messages: sales wording, prices or amounts would make them
 * advertising, which needs consent the product does not collect. Any match fails the build.
 */
const PROMO_WORDING: readonly RegExp[] = [
  /%/,
  /discount|offer|deal|sale\b|promo|coupon|buy now|limited|hurry|special|bonus|save \d/i,
  /знижк|пропозиці|акці[яїйю]|купуйте|купіть|обмежен|поспішайте|вигідн|бонус|промокод/i,
  /скидк|предложени|акци[яию]|купите|покупайте|ограниченн|спешите|выгодн|бонус|промокод/i,
  /[₴$€]|\b(?:UAH|USD|EUR)\b|грн/i,
];

const lifecycleEmails = (): [string, EmailLocale, RenderedEmail][] =>
  EMAIL_LOCALES.flatMap((locale): [string, EmailLocale, RenderedEmail][] => [
    ["trial_ending", locale, renderTrialEnding(locale)],
    ["payment_failed", locale, renderPaymentFailed(locale)],
  ]);

describe("lifecycle emails", () => {
  it.each(lifecycleEmails())(
    "%s in %s carries no promotional wording, prices or amounts",
    (_kind, _locale, email) => {
      for (const text of [email.subject, email.text])
        for (const pattern of PROMO_WORDING) expect(text).not.toMatch(pattern);
    },
  );

  // uk/ru dates end in "р."/"г.", so a sentence that ends on a date could gain a second dot.
  it.each(lifecycleEmails())(
    "%s in %s never doubles a full stop",
    (_kind, _locale, email) => {
      const prose = email.text.replace(/https?:\/\/\S+/g, "");
      expect(email.subject).not.toContain("..");
      expect(prose).not.toContain("..");
      expect(email.html).not.toContain("..");
    },
  );

  it.each(EMAIL_LOCALES)(
    "trial ending in %s states the end date and offers the unsubscribe link",
    (locale) => {
      const email = renderTrialEnding(locale);
      expect(email.text).toContain("2027");
      expect(email.subject).toContain("2027");
      expect(email.text).toContain(UNSUBSCRIBE_URL);
    },
  );

  it.each(EMAIL_LOCALES)(
    "payment failed in %s states the period end and has no unsubscribe link",
    (locale) => {
      const email = renderPaymentFailed(locale);
      expect(email.text).toContain("2027");
      expect(email.text).not.toContain("unsubscribe");
      expect(hrefsOf(email.html).every((href) => href === PROFILE_URL)).toBe(
        true,
      );
    },
  );

  it("writes the date in the reader's language", () => {
    expect(renderTrialEnding("en").subject).toContain("5 January 2027");
    expect(renderTrialEnding("uk").subject).toContain("січня");
    expect(renderTrialEnding("ru").subject).toContain("января");
  });

  it("refuses an invalid date or a non-http unsubscribe link", () => {
    expect(() =>
      renderTrialEndingEmail({
        locale: "en",
        trialEndsAt: new Date("not a date"),
        profileUrl: PROFILE_URL,
        unsubscribeUrl: UNSUBSCRIBE_URL,
      }),
    ).toThrow(EmailMessageInvalidError);
    expect(() =>
      renderTrialEndingEmail({
        locale: "en",
        trialEndsAt: TRIAL_ENDS_AT,
        profileUrl: PROFILE_URL,
        unsubscribeUrl: "javascript:alert(1)",
      }),
    ).toThrow(EmailMessageInvalidError);
  });
});

describe("escapeHtml", () => {
  it("escapes the five html-significant characters", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
});
