import {
  TEST_RECIPIENT,
  TEST_RESEND_KEY,
  jsonResponse,
  networkError,
  testMessage,
  timeoutError,
} from "../email.fixtures";
import {
  RESEND_SEND_URL,
  ResendProvider,
  classifyResendResponse,
} from "./resend.provider";

const from = { email: "no-reply@mail.example.test", name: "ReceiptMaster" };
const noHeaders = new Headers();

describe("ResendProvider request", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch");
  });
  afterEach(() => fetchMock.mockRestore());

  it("posts the message with the key, the idempotency key and a timeout", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "re_msg_1" }));
    const message = testMessage();

    const outcome = await new ResendProvider(TEST_RESEND_KEY).send({
      message,
      from,
      replyTo: "support@example.test",
    });

    expect(outcome).toEqual({
      kind: "sent",
      httpStatus: 200,
      code: "accepted",
      messageId: "re_msg_1",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(RESEND_SEND_URL);
    expect(init?.method).toBe("POST");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${TEST_RESEND_KEY}`,
      "Idempotency-Key": message.idempotencyKey,
      "content-type": "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "ReceiptMaster <no-reply@mail.example.test>",
      to: [TEST_RECIPIENT],
      subject: message.subject,
      html: message.html,
      text: message.text,
      reply_to: "support@example.test",
    });
  });

  it("leaves reply_to out when none is configured", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "re_msg_2" }));

    await new ResendProvider(TEST_RESEND_KEY).send({
      message: testMessage(),
      from,
      replyTo: null,
    });

    expect(
      JSON.parse(String(fetchMock.mock.calls[0][1]?.body)),
    ).not.toHaveProperty("reply_to");
  });

  it("passes the one-click unsubscribe headers through, and none without a URL", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: "re_msg_3" }));
    const provider = new ResendProvider(TEST_RESEND_KEY);
    const listUnsubscribeUrl =
      "https://app.example.test/api/v1/email/unsubscribe?t=abc";

    await provider.send({
      message: testMessage({ kind: "trial_ending", listUnsubscribeUrl }),
      from,
      replyTo: null,
    });
    await provider.send({ message: testMessage(), from, replyTo: null });

    const [withUrl, without] = fetchMock.mock.calls.map(([, init]) =>
      JSON.parse(String(init?.body)),
    );
    expect(withUrl.headers).toEqual({
      "List-Unsubscribe": `<${listUnsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(without).not.toHaveProperty("headers");
  });

  it.each([
    ["a timeout", timeoutError(), { kind: "ambiguous", code: "timeout" }],
    [
      "a connection reset",
      networkError("ECONNRESET"),
      { kind: "ambiguous", code: "connection_lost" },
    ],
    [
      "a refused connection",
      networkError("ECONNREFUSED"),
      { kind: "provider_failure", code: "network_error", failure: "transient" },
    ],
    [
      "a DNS failure",
      networkError("ENOTFOUND"),
      { kind: "provider_failure", code: "network_error", failure: "transient" },
    ],
  ])("reports %s without throwing", async (_name, error, expected) => {
    fetchMock.mockRejectedValue(error);

    await expect(
      new ResendProvider(TEST_RESEND_KEY).send({
        message: testMessage(),
        from,
        replyTo: null,
      }),
    ).resolves.toMatchObject({ ...expected, httpStatus: null });
  });
});

describe("classifyResendResponse", () => {
  const rejection = (status: number, name: string, message = "detail") =>
    classifyResendResponse(status, noHeaders, {
      statusCode: status,
      name,
      message,
    });

  it("counts any 2xx as sent, with the id when the body carries one", () => {
    expect(classifyResendResponse(201, noHeaders, { id: "x" })).toMatchObject({
      kind: "sent",
      messageId: "x",
    });
    expect(classifyResendResponse(200, noHeaders, {})).toEqual({
      kind: "sent",
      httpStatus: 200,
      code: "accepted",
      messageId: null,
    });
    expect(classifyResendResponse(200, noHeaders, null)).toMatchObject({
      kind: "sent",
      messageId: null,
    });
  });

  it.each([
    [422, "validation_error", "Invalid `to` field."],
    [400, "validation_error", "The email address is invalid."],
    [422, "missing_required_field", "Missing `subject` field."],
  ])("treats %s %s about the message as permanent", (status, name, message) => {
    expect(rejection(status, name, message)).toEqual({
      kind: "permanent",
      httpStatus: status,
      code: name,
    });
  });

  it.each([
    "Invalid `from` field.",
    "The sender domain is not verified.",
    "Invalid `reply_to` field.",
    "Invalid headers.",
  ])("fails over when a validation error names our sender: %p", (message) => {
    expect(rejection(422, "validation_error", message)).toMatchObject({
      kind: "provider_failure",
      failure: "auth",
    });
  });

  it.each([
    [401, "missing_api_key"],
    [401, "restricted_api_key"],
    [403, "validation_error"],
    [403, "invalid_permission"],
    [403, "suspended_api_key"],
  ])("fails over on %s %s as an auth problem", (status, name) => {
    expect(rejection(status, name)).toEqual({
      kind: "provider_failure",
      httpStatus: status,
      code: name,
      failure: "auth",
      retryAfterMs: null,
    });
  });

  it("tells a rate limit from a spent quota by name", () => {
    const rateLimited = classifyResendResponse(
      429,
      new Headers({ "retry-after": "120" }),
      { name: "rate_limit_exceeded", message: "Too many requests" },
    );
    expect(rateLimited).toMatchObject({
      kind: "provider_failure",
      failure: "transient",
      retryAfterMs: 120_000,
    });
    for (const name of ["daily_quota_exceeded", "monthly_quota_exceeded"])
      expect(rejection(429, name)).toMatchObject({
        kind: "provider_failure",
        failure: "quota",
        code: name,
      });
  });

  it("retries a concurrent idempotent request and accepts a reused key as sent", () => {
    expect(rejection(409, "concurrent_idempotent_requests")).toMatchObject({
      kind: "ambiguous",
      httpStatus: 409,
    });
    expect(rejection(409, "invalid_idempotent_request")).toEqual({
      kind: "sent",
      httpStatus: 409,
      code: "invalid_idempotent_request",
      messageId: null,
    });
  });

  it.each([500, 502, 503])("fails over on %s as transient", (status) => {
    expect(rejection(status, "application_error")).toMatchObject({
      kind: "provider_failure",
      failure: "transient",
    });
  });

  it("never lets an odd error name into the code", () => {
    expect(
      rejection(500, "Something <b>broke</b> for jane.doe@customer.example"),
    ).toMatchObject({ code: "unknown" });
    expect(classifyResendResponse(503, noHeaders, "Bad gateway")).toMatchObject(
      {
        kind: "provider_failure",
        code: "unknown",
      },
    );
  });
});
