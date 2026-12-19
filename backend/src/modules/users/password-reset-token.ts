import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { normalizedEmailOf } from "./user-email";

/** 32 random bytes as base64url without padding: always 43 characters. */
export const RESET_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const RESET_TOKEN_BYTES = 32;
const FINGERPRINT_HEX_LENGTH = 16;
export const FINGERPRINT_PATTERN = /^[a-f0-9]{16}$/;

const sha256Hex = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

export const newResetToken = (): string =>
  randomBytes(RESET_TOKEN_BYTES).toString("base64url");

/** Only this hash is stored; the token itself lives in the email and the browser alone. */
export const hashResetToken = (token: string): string => sha256Hex(token);

/** Stable per link, so a retried send is deduplicated by the provider. */
export const resetEmailIdempotencyKey = (tokenHash: string): string =>
  `password_reset:${tokenHash.slice(0, FINGERPRINT_HEX_LENGTH)}`;

/**
 * Binds a link to the account's password hash and address at issue time: a password reset,
 * a password change or an email change moves it on and kills every link issued before.
 */
export const accountFingerprint = (
  passwordHash: string,
  email: string,
): string =>
  sha256Hex(`${passwordHash}\n${normalizedEmailOf(email)}`).slice(
    0,
    FINGERPRINT_HEX_LENGTH,
  );

export function fingerprintsMatch(stored: string, current: string): boolean {
  const storedBytes = Buffer.from(stored, "utf8");
  const currentBytes = Buffer.from(current, "utf8");
  return (
    storedBytes.length === currentBytes.length &&
    timingSafeEqual(storedBytes, currentBytes)
  );
}
