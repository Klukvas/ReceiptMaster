import { EmailMessageInvalidError } from "../email.errors";
import type { EmailLocale } from "../email.types";
import { COMMON_COPY, PASSWORD_RESET_COPY, WELCOME_COPY } from "./email-copy";
import {
  type EmailBody,
  type RenderedEmail,
  assertLinkUrl,
  renderHtml,
  renderText,
} from "./email-layout";

export type { RenderedEmail } from "./email-layout";

export interface PasswordResetEmailInput {
  readonly locale: EmailLocale;
  readonly resetUrl: string;
  readonly expiresInMinutes: number;
}

export interface WelcomeEmailInput {
  readonly locale: EmailLocale;
  readonly appUrl: string;
}

const render = (subject: string, body: EmailBody): RenderedEmail => ({
  subject,
  html: renderHtml(body),
  text: renderText(body),
});

export function renderPasswordResetEmail({
  locale,
  resetUrl,
  expiresInMinutes,
}: PasswordResetEmailInput): RenderedEmail {
  assertLinkUrl(resetUrl);
  if (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 1)
    throw new EmailMessageInvalidError(
      "Reset link lifetime must be a whole number of minutes",
    );
  const copy = PASSWORD_RESET_COPY[locale];
  return render(copy.subject, {
    locale,
    heading: copy.heading,
    intro: [copy.intro],
    action: { label: copy.action, url: resetUrl },
    outro: [copy.expiry(expiresInMinutes), copy.ignore],
    ...COMMON_COPY[locale],
  });
}

export function renderWelcomeEmail({
  locale,
  appUrl,
}: WelcomeEmailInput): RenderedEmail {
  assertLinkUrl(appUrl);
  const copy = WELCOME_COPY[locale];
  return render(copy.subject, {
    locale,
    heading: copy.heading,
    intro: [copy.intro],
    action: { label: copy.action, url: appUrl },
    outro: [copy.ignore],
    ...COMMON_COPY[locale],
  });
}
