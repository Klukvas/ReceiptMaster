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
import {
  PAYMENT_FAILED_COPY,
  TRIAL_ENDING_COPY,
  formatEmailDate,
} from "./lifecycle-copy";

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

export interface TrialEndingEmailInput {
  readonly locale: EmailLocale;
  readonly trialEndsAt: Date;
  /** Where the profile (plan and billing) lives. */
  readonly profileUrl: string;
  /** The `/unsubscribe#t=…` page for this account. */
  readonly unsubscribeUrl: string;
}

export interface PaymentFailedEmailInput {
  readonly locale: EmailLocale;
  /** End of the paid period; past it an unpaid account returns to Free. */
  readonly periodEndsAt: Date;
  readonly profileUrl: string;
}

const assertDate = (date: Date): void => {
  if (Number.isNaN(date.getTime()))
    throw new EmailMessageInvalidError("Email date must be a valid date");
};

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

export function renderTrialEndingEmail({
  locale,
  trialEndsAt,
  profileUrl,
  unsubscribeUrl,
}: TrialEndingEmailInput): RenderedEmail {
  assertLinkUrl(profileUrl);
  assertLinkUrl(unsubscribeUrl);
  assertDate(trialEndsAt);
  const copy = TRIAL_ENDING_COPY[locale];
  const date = formatEmailDate(trialEndsAt, locale);
  return render(copy.subject(date), {
    locale,
    heading: copy.heading,
    intro: [copy.intro(date), copy.afterTrial],
    action: { label: copy.action, url: profileUrl },
    outro: [copy.dataStays],
    ...COMMON_COPY[locale],
    unsubscribe: {
      text: copy.unsubscribeText,
      label: copy.unsubscribeLabel,
      url: unsubscribeUrl,
    },
  });
}

/** Always sent while a payment is overdue, so it carries no unsubscribe link. */
export function renderPaymentFailedEmail({
  locale,
  periodEndsAt,
  profileUrl,
}: PaymentFailedEmailInput): RenderedEmail {
  assertLinkUrl(profileUrl);
  assertDate(periodEndsAt);
  const copy = PAYMENT_FAILED_COPY[locale];
  return render(copy.subject, {
    locale,
    heading: copy.heading,
    intro: [copy.intro, copy.whatToDo],
    action: { label: copy.action, url: profileUrl },
    outro: [
      copy.deadline(formatEmailDate(periodEndsAt, locale)),
      copy.dataStays,
      copy.ignore,
    ],
    ...COMMON_COPY[locale],
  });
}
