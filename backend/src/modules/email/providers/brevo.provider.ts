import { z } from "zod";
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

export const BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email";

const PERMANENT_CODES = new Set([
  "invalid_parameter",
  "missing_parameter",
  "out_of_range",
]);
const SCHEDULED_STATUS = 202;

// One object with both fields optional: a union of objects does not narrow without strictNullChecks.
const successSchema = z.object({
  messageId: z.string().min(1).optional(),
  messageIds: z.array(z.string().min(1)).optional(),
});
const errorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});

function readError(body: unknown): { code: string; message: string } {
  const parsed = errorSchema.safeParse(body);
  return parsed.success
    ? { code: parsed.data.code ?? "", message: parsed.data.message ?? "" }
    : { code: "", message: "" };
}

function messageIdOf(body: unknown): string | null {
  const parsed = successSchema.safeParse(body);
  if (!parsed.success) return null;
  return parsed.data.messageId ?? parsed.data.messageIds?.[0] ?? null;
}

function classifyRejection(
  status: number,
  headers: Headers,
  body: unknown,
): ProviderOutcome {
  const { code: rawCode, message } = readError(body);
  const code = toLogCode(rawCode);
  if (status === 429)
    return providerFailure(
      status,
      code,
      "transient",
      secondsHeaderMs(headers, "x-sib-ratelimit-reset"),
    );
  if (status === 401 || status === 402 || status === 403)
    return providerFailure(status, code, "auth");
  if (status === 400 && PERMANENT_CODES.has(rawCode))
    return SENDER_SIDE_REJECTION.test(message)
      ? providerFailure(status, code, "auth")
      : { kind: "permanent", httpStatus: status, code };
  return providerFailure(status, code, "transient");
}

export function classifyBrevoResponse(
  status: number,
  headers: Headers,
  body: unknown,
): ProviderOutcome {
  if (!isSuccessStatus(status)) return classifyRejection(status, headers, body);
  // Any 2xx means Brevo took the message: sending it again elsewhere would duplicate it,
  // so a body without a readable id still counts as sent. 202 is accepted for later delivery.
  const code = status === SCHEDULED_STATUS ? "scheduled" : "accepted";
  return {
    kind: "sent",
    httpStatus: status,
    code,
    messageId: messageIdOf(body),
  };
}

export class BrevoProvider implements EmailProvider {
  readonly name = "brevo" as const;
  // Brevo documents no idempotency, so an ambiguous send is never repeated here.
  readonly honoursIdempotencyKey = false;

  constructor(private readonly apiKey: string) {}

  async send({
    message,
    from,
    replyTo,
  }: ProviderSendRequest): Promise<ProviderOutcome> {
    const headers = listUnsubscribeHeaders(message);
    const exchange = await postJson(
      BREVO_SEND_URL,
      { "api-key": this.apiKey, accept: "application/json" },
      {
        sender: from.name
          ? { email: from.email, name: from.name }
          : { email: from.email },
        to: [{ email: message.to.email }],
        subject: message.subject,
        htmlContent: message.html,
        textContent: message.text,
        ...(replyTo ? { replyTo: { email: replyTo } } : {}),
        ...(headers ? { headers } : {}),
      },
    );
    return exchange.kind === "response"
      ? classifyBrevoResponse(exchange.status, exchange.headers, exchange.body)
      : outcomeWithoutResponse(exchange);
  }
}
