import type { EmailSenderIdentity } from "../email.config";
import type { EmailMessage, EmailProviderName } from "../email.types";

/**
 * transient: network, 5xx, timeout, rate limit; auth: 401/402/403 and sender/domain rejections;
 * quota: the provider's daily or monthly sending allowance is spent.
 */
export type ProviderFailureClass = "transient" | "auth" | "quota";

export type ProviderOutcome =
  | {
      readonly kind: "sent";
      readonly httpStatus: number;
      readonly code: string;
      readonly messageId: string | null;
    }
  | {
      readonly kind: "permanent";
      readonly httpStatus: number;
      readonly code: string;
    }
  | {
      readonly kind: "provider_failure";
      readonly httpStatus: number | null;
      readonly code: string;
      readonly failure: ProviderFailureClass;
      readonly retryAfterMs: number | null;
    }
  | {
      /** The request may have been accepted: a timeout or a connection lost after sending. */
      readonly kind: "ambiguous";
      readonly httpStatus: number | null;
      readonly code: string;
    };

export interface ProviderSendRequest {
  readonly message: EmailMessage;
  readonly from: EmailSenderIdentity;
  readonly replyTo: string | null;
}

export interface EmailProvider {
  readonly name: EmailProviderName;
  /** A repeat with the same idempotency key is never delivered twice, so an ambiguous send may be retried. */
  readonly honoursIdempotencyKey: boolean;
  /** Never rejects: every failure is reported as an outcome. */
  send(request: ProviderSendRequest): Promise<ProviderOutcome>;
}

/** RFC 8058 one-click unsubscribe headers, or null when the message carries no unsubscribe URL. */
export function listUnsubscribeHeaders(
  message: EmailMessage,
): Readonly<Record<string, string>> | null {
  if (!message.listUnsubscribeUrl) return null;
  return {
    "List-Unsubscribe": `<${message.listUnsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
