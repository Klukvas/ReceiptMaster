/**
 * Before repeating an ambiguous send with the same idempotency key. Resend answers 409
 * `concurrent_idempotent_requests` while the first request is still being processed, so an
 * immediate retry would usually just fail over and risk a duplicate.
 */
export const SAME_KEY_RETRY_DELAY_MS = 1_500;

export type RetryPause = (ms: number) => Promise<void>;

/** Optional provider token: specs pass an instant pause so they stay fast and deterministic. */
export const EMAIL_RETRY_PAUSE = Symbol("EMAIL_RETRY_PAUSE");

export const waitFor: RetryPause = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));
