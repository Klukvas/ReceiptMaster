import { Logger } from "@nestjs/common";
import { idempotencyRef, maskRecipient } from "./email-log";
import {
  TEST_BREVO_KEY,
  TEST_RECIPIENT,
  TEST_RESEND_KEY,
  TEST_RESET_TOKEN,
  TEST_RESET_URL,
  configServiceFor,
  fullEmailEnv,
  jsonResponse,
  networkError,
  routeFetch,
  testMessage,
  timeoutError,
} from "./email.fixtures";
import { EmailSenderService } from "./email-sender.service";

describe("maskRecipient", () => {
  it.each([
    [TEST_RECIPIENT, "***@customer.example"],
    ["Someone@Mail.Example.TEST", "***@mail.example.test"],
    ["no-at-sign", "***"],
    ["trailing@", "***"],
  ])("masks %p as %p", (email, masked) => {
    expect(maskRecipient(email)).toBe(masked);
  });
});

describe("idempotencyRef", () => {
  it("is short, stable and does not contain the key", () => {
    const key = "password_reset:0123456789abcdef";
    expect(idempotencyRef(key)).toMatch(/^[0-9a-f]{12}$/);
    expect(idempotencyRef(key)).toBe(idempotencyRef(key));
    expect(idempotencyRef(key)).not.toContain("0123456789abcdef");
  });
});

describe("email log hygiene", () => {
  const BODY_MARKER = "BODYLEAK";
  const lines: string[] = [];
  let fetchMock: jest.SpiedFunction<typeof fetch>;
  let clock: number;

  const leakyBody = (name: string) => ({
    name,
    code: name,
    // No sender words, so a 4xx validation error reads as a rejection of the message.
    message: `${BODY_MARKER} rejected ${TEST_RECIPIENT} ${TEST_RESET_URL}`,
  });

  beforeEach(() => {
    lines.length = 0;
    clock = Date.parse("2026-12-19T12:00:00.000Z");
    jest.spyOn(Date, "now").mockImplementation(() => clock);
    fetchMock = jest.spyOn(globalThis, "fetch");
    const capture = (...args: unknown[]) => {
      lines.push(args.map((arg) => JSON.stringify(arg)).join(" "));
    };
    jest.spyOn(Logger.prototype, "log").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "error").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "debug").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "verbose").mockImplementation(capture);
  });
  afterEach(() => jest.restoreAllMocks());

  const expectNoSecrets = () => {
    expect(lines.length).toBeGreaterThan(0);
    const output = lines.join("\n");
    for (const secret of [
      TEST_RESEND_KEY,
      TEST_BREVO_KEY,
      TEST_RECIPIENT,
      "jane.doe",
      TEST_RESET_TOKEN,
      TEST_RESET_URL,
      "reset-password",
      "password_reset:0123456789abcdef",
      BODY_MARKER,
      "Скидання",
    ])
      expect(output).not.toContain(secret);
  };

  it("logs no key, address, link, token, subject or provider body on any path", async () => {
    routeFetch(fetchMock, {
      resend: [
        () => jsonResponse(leakyBody("rate_limit_exceeded"), 429),
        () => {
          throw timeoutError();
        },
        () => jsonResponse(leakyBody("validation_error"), 403),
        () => jsonResponse(leakyBody("validation_error"), 422),
        () => jsonResponse(leakyBody("daily_quota_exceeded"), 429),
      ],
      brevo: [
        () => jsonResponse({ messageId: "<b1@relay>" }, 201),
        () => {
          throw networkError("ECONNREFUSED");
        },
        () => jsonResponse(leakyBody("not_enough_credits"), 402),
      ],
    });
    const sender = new EmailSenderService(
      configServiceFor({ ...fullEmailEnv, EMAIL_RESEND_DAILY_CAP: "x" }),
    );

    for (let round = 0; round < 6; round += 1) {
      await sender.send(testMessage()).catch(() => undefined);
      clock += 16 * 60_000;
    }
    await sender
      .send(testMessage({ kind: "welcome", idempotencyKey: "welcome:user-1" }))
      .catch(() => undefined);

    expectNoSecrets();
  });

  it("logs nothing secret while dormant or misconfigured", async () => {
    const sender = new EmailSenderService(
      configServiceFor({
        RESEND_API_KEY: TEST_RESEND_KEY,
        EMAIL_FROM: `${TEST_RECIPIENT} <${TEST_RESEND_KEY}>`,
        EMAIL_REPLY_TO: TEST_RESET_URL,
      }),
    );

    await sender.send(testMessage());

    expectNoSecrets();
  });
});
