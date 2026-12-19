import type { ConfigService } from "@nestjs/config";
import type { EnvConfig } from "../../config/env.schema";
import type { EmailEnv } from "./email.config";
import type { EmailMessage } from "./email.types";

/** Synthetic values for specs. None of them is a real key or mailbox. */
export const TEST_RESEND_KEY = "re_test_LEAKCHECK_resend_key_0001";
export const TEST_BREVO_KEY = "xkeysib-test-LEAKCHECK-brevo-key-0002";
export const TEST_RECIPIENT = "jane.doe@customer.example";
export const TEST_RESET_TOKEN =
  "Tok3n_LEAKCHECK_reset_value_43_chars_long_abcde";
export const TEST_RESET_URL = `https://app.example.test/reset-password#token=${TEST_RESET_TOKEN}`;

export const fullEmailEnv: EmailEnv = {
  RESEND_API_KEY: TEST_RESEND_KEY,
  BREVO_API_KEY: TEST_BREVO_KEY,
  EMAIL_FROM: "ReceiptMaster <no-reply@mail.example.test>",
  EMAIL_REPLY_TO: "support@example.test",
};

export const configServiceFor = (env: EmailEnv): ConfigService<EnvConfig> =>
  ({ get: (key: string) => env[key as keyof EmailEnv] }) as never;

export const testMessage = (
  overrides: Partial<EmailMessage> = {},
): EmailMessage => ({
  kind: "password_reset",
  locale: "uk",
  to: { email: TEST_RECIPIENT, userId: "user-1" },
  subject: "Скидання пароля в ReceiptMaster",
  html: `<a href="${TEST_RESET_URL}">reset</a>`,
  text: `Reset: ${TEST_RESET_URL}`,
  idempotencyKey: "password_reset:0123456789abcdef",
  ...overrides,
});

export const jsonResponse = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response => new Response(JSON.stringify(body), { status, headers });

export const timeoutError = (): Error =>
  Object.assign(new Error("The operation was aborted due to timeout"), {
    name: "TimeoutError",
  });

export const networkError = (code: string): Error =>
  Object.assign(new TypeError("fetch failed"), { cause: { code } });

type Reply = () => Response | Promise<Response>;

/**
 * A fetch stand-in that answers each provider from its own queue of replies; the last reply
 * repeats. A reply may throw to stand for a network failure.
 */
export function routeFetch(
  fetchMock: jest.SpiedFunction<typeof fetch>,
  replies: { readonly resend?: Reply[]; readonly brevo?: Reply[] },
): void {
  const served = { resend: 0, brevo: 0 };
  fetchMock.mockImplementation(async (input) => {
    const provider = String(input).includes("resend") ? "resend" : "brevo";
    const queue = replies[provider] ?? [];
    if (queue.length === 0) throw new Error(`unexpected ${provider} call`);
    const reply = queue[Math.min(served[provider], queue.length - 1)];
    served[provider] += 1;
    return reply();
  });
}

export const callsTo = (
  fetchMock: jest.SpiedFunction<typeof fetch>,
  provider: "resend" | "brevo",
): RequestInit[] =>
  fetchMock.mock.calls
    .filter(([input]) => String(input).includes(provider))
    .map(([, init]) => init ?? {});
