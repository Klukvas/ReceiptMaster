import { createHash } from "crypto";
import type { Logger } from "@nestjs/common";

export type EmailLogEvent =
  | "email.attempt"
  | "email.sent"
  | "email.failed"
  | "email.dormant"
  | "email.budget.skipped"
  | "email.budget.provider_skipped"
  | "email.circuit.open"
  | "email.circuit.close"
  | "email.circuit.all_open"
  | "email.provider.misconfigured"
  | "email.provider.quota"
  | "email.config.invalid"
  | "email.lifecycle.scan"
  | "email.lifecycle.locked"
  | "email.lifecycle.claim_kept"
  | "email.lifecycle.failed"
  | "email.unsubscribe";

export type EmailLogLevel = "log" | "warn" | "error";

/**
 * Only scalars, so a message, a provider body or an error object cannot slip into a log line.
 * Callers must never pass an API key, a link, a token or a full address.
 */
export type EmailLogFields = Readonly<
  Record<string, string | number | boolean | null>
>;

const REF_LENGTH = 12;

/** "***@example.com": the domain helps diagnose delivery, the mailbox is personal data. */
export function maskRecipient(email: string): string {
  const at = email.lastIndexOf("@");
  const domain =
    at >= 0
      ? email
          .slice(at + 1)
          .trim()
          .toLowerCase()
      : "";
  return domain ? `***@${domain}` : "***";
}

/** A stable reference to one logical email that does not reveal what the key was built from. */
export function idempotencyRef(idempotencyKey: string): string {
  return createHash("sha256")
    .update(idempotencyKey)
    .digest("hex")
    .slice(0, REF_LENGTH);
}

/** One line per event: `<event> {json}`, so it can be grepped by event and parsed. */
export function emitEmailLog(
  logger: Logger,
  level: EmailLogLevel,
  event: EmailLogEvent,
  fields: EmailLogFields,
): void {
  logger[level](`${event} ${JSON.stringify(fields)}`);
}
