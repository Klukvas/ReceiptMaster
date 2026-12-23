import {
  TEST_BREVO_KEY,
  TEST_RECIPIENT,
  jsonResponse,
  testMessage,
  timeoutError,
} from "../email.fixtures";
import {
  BREVO_SEND_URL,
  BrevoProvider,
  classifyBrevoResponse,
} from "./brevo.provider";

const noHeaders = new Headers();

describe("BrevoProvider request", () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, "fetch");
  });
  afterEach(() => fetchMock.mockRestore());

  it("posts the message with the api-key header and no idempotency key", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ messageId: "<b1@relay>" }, 201));
    const message = testMessage();

    const outcome = await new BrevoProvider(TEST_BREVO_KEY).send({
      message,
      from: { email: "no-reply@mail.example.test", name: "ReceiptMaster" },
      replyTo: "support@example.test",
    });

    expect(outcome).toEqual({
      kind: "sent",
      httpStatus: 201,
      code: "accepted",
      messageId: "<b1@relay>",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(BREVO_SEND_URL);
    expect(init?.headers).toEqual({
      "api-key": TEST_BREVO_KEY,
      accept: "application/json",
      "content-type": "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      sender: { email: "no-reply@mail.example.test", name: "ReceiptMaster" },
      to: [{ email: TEST_RECIPIENT }],
      subject: message.subject,
      htmlContent: message.html,
      textContent: message.text,
      replyTo: { email: "support@example.test" },
    });
  });

  it("sends a sender without a name as the address alone", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ messageId: "<b2@relay>" }, 201));

    await new BrevoProvider(TEST_BREVO_KEY).send({
      message: testMessage(),
      from: { email: "no-reply@mail.example.test", name: null },
      replyTo: null,
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.sender).toEqual({ email: "no-reply@mail.example.test" });
    expect(body).not.toHaveProperty("replyTo");
  });

  it("passes the one-click unsubscribe headers through, and none without a URL", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ messageId: "<b3@relay>" }, 201));
    const provider = new BrevoProvider(TEST_BREVO_KEY);
    const from = { email: "no-reply@mail.example.test", name: null };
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

  it("reports a timeout as ambiguous", async () => {
    fetchMock.mockRejectedValue(timeoutError());

    await expect(
      new BrevoProvider(TEST_BREVO_KEY).send({
        message: testMessage(),
        from: { email: "no-reply@mail.example.test", name: null },
        replyTo: null,
      }),
    ).resolves.toEqual({
      kind: "ambiguous",
      httpStatus: null,
      code: "timeout",
    });
  });
});

describe("classifyBrevoResponse", () => {
  const rejection = (status: number, code: string, message = "detail") =>
    classifyBrevoResponse(status, noHeaders, { code, message });

  it("counts 201 with a message id as sent", () => {
    expect(
      classifyBrevoResponse(201, noHeaders, { messageId: "<m@relay>" }),
    ).toMatchObject({ kind: "sent", messageId: "<m@relay>" });
  });

  it("counts 202 as sent, with or without an id", () => {
    expect(classifyBrevoResponse(202, noHeaders, {})).toEqual({
      kind: "sent",
      httpStatus: 202,
      code: "scheduled",
      messageId: null,
    });
    expect(
      classifyBrevoResponse(202, noHeaders, { messageIds: ["<m1@relay>"] }),
    ).toMatchObject({ kind: "sent", messageId: "<m1@relay>" });
  });

  it("counts another 2xx without a readable id as sent, so it is never sent twice", () => {
    for (const body of [{}, null, { messageIds: [] }])
      expect(classifyBrevoResponse(201, noHeaders, body)).toEqual({
        kind: "sent",
        httpStatus: 201,
        code: "accepted",
        messageId: null,
      });
  });

  it.each(["invalid_parameter", "missing_parameter", "out_of_range"])(
    "treats 400 %s about the message as permanent",
    (code) => {
      expect(rejection(400, code, "email is not valid in to")).toEqual({
        kind: "permanent",
        httpStatus: 400,
        code,
      });
    },
  );

  it("fails over when a parameter error names our sender", () => {
    expect(
      rejection(400, "invalid_parameter", "Sender is not valid"),
    ).toMatchObject({ kind: "provider_failure", failure: "auth" });
  });

  it.each([
    [401, "unauthorized"],
    [402, "not_enough_credits"],
    [403, "permission_denied"],
  ])("fails over on %s %s as an account problem", (status, code) => {
    expect(rejection(status, code)).toMatchObject({
      kind: "provider_failure",
      httpStatus: status,
      code,
      failure: "auth",
    });
  });

  it("waits for the rate limit reset Brevo announces", () => {
    expect(
      classifyBrevoResponse(
        429,
        new Headers({ "x-sib-ratelimit-reset": "300" }),
        { code: "too_many_requests", message: "slow down" },
      ),
    ).toMatchObject({
      kind: "provider_failure",
      failure: "transient",
      retryAfterMs: 300_000,
    });
  });

  it.each([500, 502, 503])("fails over on %s as transient", (status) => {
    expect(classifyBrevoResponse(status, noHeaders, null)).toMatchObject({
      kind: "provider_failure",
      httpStatus: status,
      code: "unknown",
      failure: "transient",
    });
  });
});
