import type { EmailAttempt, EmailKind } from "./email.types";

export abstract class EmailDeliveryError extends Error {
  abstract readonly retryable: boolean;

  constructor(
    message: string,
    readonly kind: EmailKind,
    readonly attempts: readonly EmailAttempt[],
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** A provider rejected the message itself (recipient or payload). Never retried, never failed over. */
export class EmailPermanentError extends EmailDeliveryError {
  readonly retryable = false as const;
}

/** Every provider tried failed, timed out or is cooling down. Retry later with the same idempotencyKey. */
export class EmailTransientError extends EmailDeliveryError {
  readonly retryable = true as const;

  constructor(
    message: string,
    kind: EmailKind,
    attempts: readonly EmailAttempt[],
    readonly retryAfterMs: number,
  ) {
    super(message, kind, attempts);
  }
}

/** A caller bug: a malformed address, a line break in the subject, a bad idempotency key, a bad link. */
export class EmailMessageInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
