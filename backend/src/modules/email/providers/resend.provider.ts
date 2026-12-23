import { z } from "zod";
import { formatSenderIdentity } from "../email.config";
import {
  type EmailProvider,
  type ProviderOutcome,
  type ProviderSendRequest,
  listUnsubscribeHeaders,
} from "./email-provider";
import {
  SENDER_SIDE_REJECTION,
  isSuccessStatus,
  outcomeWithoutResponse,
  postJson,
  providerFailure,
  secondsHeaderMs,
  toLogCode,
} from "./provider-http";

export const RESEND_SEND_URL = "https://api.resend.com/emails";

const PERMANENT_NAMES = new Set(["validation_error", "missing_required_field"]);
const QUOTA_NAMES = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

const successSchema = z.object({ id: z.string().min(1) });
const errorSchema = z.object({
  name: z.string().optional(),
  message: z.string().optional(),
});

function readError(body: unknown): { name: string; message: string } {
  const parsed = errorSchema.safeParse(body);
  return parsed.success
    ? { name: parsed.data.name ?? "", message: parsed.data.message ?? "" }
    : { name: "", message: "" };
}

function classifyConflict(status: number, name: string): ProviderOutcome {
  // Another request with this key is still in flight: retrying with the same key is safe.
  if (name === "concurrent_idempotent_requests")
    return { kind: "ambiguous", httpStatus: status, code: name };
  // The key was already used, so an earlier attempt was accepted; sending again would duplicate.
  if (name === "invalid_idempotent_request")
    return { kind: "sent", httpStatus: status, code: name, messageId: null };
  return providerFailure(status, toLogCode(name), "transient");
}

function classifyRejection(
  status: number,
  headers: Headers,
  body: unknown,
): ProviderOutcome {
  const { name, message } = readError(body);
  const code = toLogCode(name);
  if (status === 409) return classifyConflict(status, name);
  if (status === 429)
    return QUOTA_NAMES.has(name)
      ? providerFailure(status, code, "quota")
      : providerFailure(
          status,
          code,
          "transient",
          secondsHeaderMs(headers, "retry-after"),
        );
  if (status === 401 || status === 402 || status === 403)
    return providerFailure(status, code, "auth");
  if ((status === 400 || status === 422) && PERMANENT_NAMES.has(name))
    return SENDER_SIDE_REJECTION.test(message)
      ? providerFailure(status, code, "auth")
      : { kind: "permanent", httpStatus: status, code };
  return providerFailure(status, code, "transient");
}

export function classifyResendResponse(
  status: number,
  headers: Headers,
  body: unknown,
): ProviderOutcome {
  if (!isSuccessStatus(status)) return classifyRejection(status, headers, body);
  // Any 2xx means Resend took the message; a body without a readable id must not send it twice.
  const parsed = successSchema.safeParse(body);
  return {
    kind: "sent",
    httpStatus: status,
    code: "accepted",
    messageId: parsed.success ? parsed.data.id : null,
  };
}

export class ResendProvider implements EmailProvider {
  readonly name = "resend" as const;
  readonly honoursIdempotencyKey = true;

  constructor(private readonly apiKey: string) {}

  async send({
    message,
    from,
    replyTo,
  }: ProviderSendRequest): Promise<ProviderOutcome> {
    const headers = listUnsubscribeHeaders(message);
    const exchange = await postJson(
      RESEND_SEND_URL,
      {
        Authorization: `Bearer ${this.apiKey}`,
        "Idempotency-Key": message.idempotencyKey,
      },
      {
        from: formatSenderIdentity(from),
        to: [message.to.email],
        subject: message.subject,
        html: message.html,
        text: message.text,
        ...(replyTo ? { reply_to: replyTo } : {}),
        ...(headers ? { headers } : {}),
      },
    );
    return exchange.kind === "response"
      ? classifyResendResponse(exchange.status, exchange.headers, exchange.body)
      : outcomeWithoutResponse(exchange);
  }
}
