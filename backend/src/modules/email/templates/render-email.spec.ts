import { EmailMessageInvalidError } from "../email.errors";
import { EMAIL_LOCALES, type EmailLocale } from "../email.types";
import { COMMON_COPY, PASSWORD_RESET_COPY, WELCOME_COPY } from "./email-copy";
import { escapeHtml } from "./email-layout";
import {
  type RenderedEmail,
  renderPasswordResetEmail,
  renderWelcomeEmail,
} from "./render-email";

const RESET_URL = "https://app.example.test/reset-password#token=abc_DEF-123";
const APP_URL = "https://app.example.test/";

type RenderCase = [
  kind: string,
  locale: EmailLocale,
  email: RenderedEmail,
  link: string,
];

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
      RESET_URL,
    ],
    [
      "welcome",
      locale,
      renderWelcomeEmail({ locale, appUrl: APP_URL }),
      APP_URL,
    ],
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
    "%s in %s has a one-line subject, an html and a text part, and only the given link",
    (_kind, locale, email, link) => {
      expect(email.subject).toMatch(/\S/);
      expect(email.subject).not.toMatch(/[\r\n]/);
      expect(email.html).toContain(`<html lang="${locale}">`);
      expect(email.text).toContain(link);
      expect(new Set(hrefsOf(email.html))).toEqual(new Set([link]));
      expect(email.text.match(/https?:\/\/\S+/g)).toEqual([link]);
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

describe("escapeHtml", () => {
  it("escapes the five html-significant characters", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
});
