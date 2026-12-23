export const EMAIL_LOCALES = ["uk", "ru", "en"] as const;
export type EmailLocale = (typeof EMAIL_LOCALES)[number];

export const EMAIL_PROVIDERS = ["resend", "brevo"] as const;
export type EmailProviderName = (typeof EMAIL_PROVIDERS)[number];

export const EMAIL_KINDS = [
  "password_reset",
  "welcome",
  "trial_ending",
  "payment_failed",
] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];

/** Service emails the hourly lifecycle scan sends; each is sent at most once per period. */
export const LIFECYCLE_EMAIL_KINDS = [
  "trial_ending",
  "payment_failed",
] as const;
export type LifecycleEmailKind = (typeof LIFECYCLE_EMAIL_KINDS)[number];

export interface EmailRecipient {
  /** Exactly one address. Never logged: logs carry the domain only. */
  readonly email: string;
  readonly userId: string | null;
}

export interface EmailMessage {
  readonly kind: EmailKind;
  readonly locale: EmailLocale;
  readonly to: EmailRecipient;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /**
   * Stable for one logical email across retries and providers, /^[A-Za-z0-9:._-]{1,128}$/.
   * Sent to Resend as Idempotency-Key, so a repeat inside 24 h is not delivered twice.
   */
  readonly idempotencyKey: string;
  /**
   * Absolute http(s) URL that switches this kind of email off with one POST (RFC 8058). When set,
   * providers send `List-Unsubscribe: <url>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.
   */
  readonly listUnsubscribeUrl?: string;
}

export type EmailAttemptOutcome =
  | "sent"
  | "permanent"
  | "provider_failure"
  | "ambiguous";

export interface EmailAttempt {
  readonly provider: EmailProviderName;
  readonly outcome: EmailAttemptOutcome;
  readonly httpStatus: number | null;
  /** A machine code (provider error name or our own), never a provider body. */
  readonly code: string;
  readonly durationMs: number;
}

export type EmailSendResult =
  | {
      readonly status: "sent";
      readonly provider: EmailProviderName;
      /** null when the provider accepted the message without returning an id. */
      readonly providerMessageId: string | null;
      /** Sent by a provider other than the configured primary. */
      readonly failedOver: boolean;
      readonly attempts: readonly EmailAttempt[];
    }
  | { readonly status: "dormant" }
  | { readonly status: "skipped"; readonly reason: "budget" };

export interface EmailSender {
  /** At least one API key and a valid EMAIL_FROM. */
  isEnabled(): boolean;
  /** Try order, primary first; empty while dormant. */
  providers(): readonly EmailProviderName[];
  /**
   * Resolves "sent", "dormant" or "skipped" (daily budget spent). Rejects only with
   * EmailMessageInvalidError, EmailPermanentError or EmailTransientError.
   */
  send(message: EmailMessage): Promise<EmailSendResult>;
}

export const EMAIL_SENDER = Symbol("EMAIL_SENDER");
