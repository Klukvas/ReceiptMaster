import {
  DEFAULT_DAILY_CAPS,
  formatSenderIdentity,
  parseSenderIdentity,
  resolveEmailConfig,
} from "./email.config";
import {
  TEST_BREVO_KEY,
  TEST_RESEND_KEY,
  fullEmailEnv,
} from "./email.fixtures";

const providerNames = (env: Parameters<typeof resolveEmailConfig>[0]) => {
  const { config } = resolveEmailConfig(env);
  return config.status === "enabled"
    ? config.providers.map(({ name }) => name)
    : [];
};

describe("resolveEmailConfig", () => {
  it("is enabled with both keys, Resend first by default", () => {
    const { config, problems } = resolveEmailConfig(fullEmailEnv);

    expect(problems).toEqual([]);
    expect(config).toEqual({
      status: "enabled",
      from: { email: "no-reply@mail.example.test", name: "ReceiptMaster" },
      replyTo: "support@example.test",
      providers: [
        { name: "resend", apiKey: TEST_RESEND_KEY },
        { name: "brevo", apiKey: TEST_BREVO_KEY },
      ],
      dailyCaps: DEFAULT_DAILY_CAPS,
    });
  });

  it("puts Brevo first when it is the configured primary", () => {
    expect(
      providerNames({ ...fullEmailEnv, EMAIL_PRIMARY_PROVIDER: " Brevo " }),
    ).toEqual(["brevo", "resend"]);
  });

  it.each([
    ["RESEND_API_KEY", ["brevo"]],
    ["BREVO_API_KEY", ["resend"]],
  ])("uses the other provider alone without %s", (missing, expected) => {
    expect(providerNames({ ...fullEmailEnv, [missing]: "  " })).toEqual(
      expected,
    );
  });

  it.each([
    ["no key", { EMAIL_FROM: "no-reply@example.test" }, "no_api_key"],
    ["a key but no sender", { RESEND_API_KEY: TEST_RESEND_KEY }, "no_from"],
    [
      "an empty sender",
      { RESEND_API_KEY: TEST_RESEND_KEY, EMAIL_FROM: "" },
      "no_from",
    ],
    [
      "a malformed sender",
      { RESEND_API_KEY: TEST_RESEND_KEY, EMAIL_FROM: "ReceiptMaster <oops>" },
      "invalid_from",
    ],
  ])("stays dormant with %s", (_name, env, reason) => {
    expect(resolveEmailConfig(env).config).toMatchObject({
      status: "dormant",
      reason,
    });
  });

  it("reports a malformed sender by key, without its value", () => {
    const { problems } = resolveEmailConfig({
      ...fullEmailEnv,
      EMAIL_FROM: "Evil\r\nBcc: x@y.test <a@b.test>",
    });

    expect(problems).toEqual([
      { key: "EMAIL_FROM", problem: expect.any(String) },
    ]);
    expect(JSON.stringify(problems)).not.toContain("Evil");
  });

  it("falls back to defaults for an unknown primary and unusable caps", () => {
    const { config, problems } = resolveEmailConfig({
      ...fullEmailEnv,
      EMAIL_PRIMARY_PROVIDER: "postfix",
      EMAIL_RESEND_DAILY_CAP: "lots",
      EMAIL_BREVO_DAILY_CAP: "0",
    });

    expect(config.dailyCaps).toEqual(DEFAULT_DAILY_CAPS);
    expect(problems.map(({ key }) => key)).toEqual([
      "EMAIL_PRIMARY_PROVIDER",
      "EMAIL_RESEND_DAILY_CAP",
      "EMAIL_BREVO_DAILY_CAP",
    ]);
    expect(
      providerNames({ ...fullEmailEnv, EMAIL_PRIMARY_PROVIDER: "x" }),
    ).toEqual(["resend", "brevo"]);
  });

  it("reads custom daily caps", () => {
    const { config } = resolveEmailConfig({
      ...fullEmailEnv,
      EMAIL_RESEND_DAILY_CAP: "40",
      EMAIL_BREVO_DAILY_CAP: "250",
    });
    expect(config.dailyCaps).toEqual({ resend: 40, brevo: 250 });
  });

  it("enables a quoted display name instead of staying dormant", () => {
    const { config, problems } = resolveEmailConfig({
      ...fullEmailEnv,
      EMAIL_FROM: '"ReceiptMaster" <no-reply@example.org>',
    });

    expect(problems).toEqual([]);
    expect(config).toMatchObject({
      status: "enabled",
      from: { email: "no-reply@example.org", name: "ReceiptMaster" },
    });
  });

  it("drops a malformed reply-to and keeps sending", () => {
    const { config, problems } = resolveEmailConfig({
      ...fullEmailEnv,
      EMAIL_REPLY_TO: "support at example",
    });
    expect(config).toMatchObject({ status: "enabled", replyTo: null });
    expect(problems).toEqual([
      { key: "EMAIL_REPLY_TO", problem: expect.any(String) },
    ]);
  });
});

describe("sender identity", () => {
  it.each([
    ["no-reply@example.test", { email: "no-reply@example.test", name: null }],
    [
      "ReceiptMaster <no-reply@example.test>",
      { email: "no-reply@example.test", name: "ReceiptMaster" },
    ],
    [
      "Чеки ReceiptMaster  < no-reply@example.test >",
      { email: "no-reply@example.test", name: "Чеки ReceiptMaster" },
    ],
    [
      '"ReceiptMaster" <no-reply@example.org>',
      { email: "no-reply@example.org", name: "ReceiptMaster" },
    ],
    [
      "Чеки <no-reply@пошта.укр>",
      { email: "no-reply@пошта.укр", name: "Чеки" },
    ],
  ])("parses %p", (value, expected) => {
    expect(parseSenderIdentity(value)).toEqual(expected);
  });

  it.each([
    "not-an-address",
    "Name <not-an-address>",
    'Evil "Name" <a@example.test>',
    "Name, Inc <a@example.test>",
    "a@example.test, b@example.test",
    '"Evil"Name" <a@example.test>',
    '"" <a@example.test>',
  ])("refuses %p", (value) => {
    expect(parseSenderIdentity(value)).toBeNull();
  });

  it("formats the identity the way Resend expects", () => {
    expect(
      formatSenderIdentity({ email: "a@example.test", name: "ReceiptMaster" }),
    ).toBe("ReceiptMaster <a@example.test>");
    expect(formatSenderIdentity({ email: "a@example.test", name: null })).toBe(
      "a@example.test",
    );
  });
});
