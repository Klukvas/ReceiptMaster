import { errorBodyOf } from "../../lib/api-errors";

/** RFC 5321 caps a forward path at 254 characters; anything longer cannot be an address. */
const MAX_EMAIL_LENGTH = 254;
const PLAUSIBLE_EMAIL = /^[^\s@]+@[^\s@]+$/;

/**
 * The verified Google address a GOOGLE_ACCOUNT_EXISTS refusal carries, or undefined when the
 * body has none or it does not look like an address.
 */
export function accountExistsEmailOf(error: unknown): string | undefined {
  const email = errorBodyOf(error)?.email;
  if (typeof email !== "string") return undefined;
  const trimmed = email.trim();
  return trimmed.length <= MAX_EMAIL_LENGTH && PLAUSIBLE_EMAIL.test(trimmed)
    ? trimmed
    : undefined;
}

// Kept in memory, never in the URL: the address must not reach history, logs or referrers.
let pendingEmail: string | undefined;

/** Hands an email to the next login form that opens in this page load. */
export function offerLoginPrefill(email: string | undefined): void {
  pendingEmail = email;
}

/** The offered email, once: a later login form starts empty again. */
export function takeLoginPrefill(): string | undefined {
  const email = pendingEmail;
  pendingEmail = undefined;
  return email;
}
