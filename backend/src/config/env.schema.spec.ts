import { envSchema } from "./env.schema";
const base = { JWT_SECRET: "test-only-validation-value-32-characters" };
const publicOrigin = { FRONTEND_URL: "https://example.test" };
const billing = {
  BILLING_ENABLED: true,
  CREEM_API_KEY: "test-value",
  CREEM_WEBHOOK_SECRET: "test-value",
  CREEM_PRO_PRODUCT_ID: "prod_test_pro",
  CREEM_BUSINESS_PRODUCT_ID: "prod_test_business",
  CREEM_ENVIRONMENT: "production",
  ...publicOrigin,
};
describe("production billing configuration", () => {
  it.each(Object.keys(billing).filter((key) => key !== "BILLING_ENABLED"))(
    "rejects missing %s in production",
    (key) => {
      const input = {
        ...base,
        ...billing,
        NODE_ENV: "production",
        [key]: undefined,
      };
      expect(envSchema.safeParse(input).success).toBe(false);
    },
  );
  it("rejects test mode in production and accepts complete production configuration", () => {
    expect(
      envSchema.safeParse({
        ...base,
        ...billing,
        NODE_ENV: "production",
        CREEM_ENVIRONMENT: "test",
      }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({ ...base, ...billing, NODE_ENV: "production" })
        .success,
    ).toBe(true);
    expect(envSchema.safeParse({ ...base, NODE_ENV: "test" }).success).toBe(
      true,
    );
  });
});

describe("migration startup switch", () => {
  it("parses false explicitly so restricted runtime roles can disable migrations", () => {
    expect(
      envSchema.parse({ ...base, AUTO_RUN_MIGRATIONS: "false" })
        .AUTO_RUN_MIGRATIONS,
    ).toBe(false);
    expect(
      envSchema.parse({ ...base, AUTO_RUN_MIGRATIONS: "true" })
        .AUTO_RUN_MIGRATIONS,
    ).toBe(true);
    expect(
      envSchema.safeParse({ ...base, AUTO_RUN_MIGRATIONS: "typo" }).success,
    ).toBe(false);
  });
});

describe("production public origin", () => {
  const production = { ...base, NODE_ENV: "production" };

  it("accepts the origin the release sets, with billing off", () => {
    expect(
      envSchema.parse({
        ...production,
        FRONTEND_URL: "https://receiptmaster.org",
      }).FRONTEND_URL,
    ).toBe("https://receiptmaster.org");
  });

  it.each([
    undefined,
    "",
    "not-a-url",
    "http://localhost:5173",
    "https://localhost",
    "http://receiptmaster.org",
    "https://receiptmaster.org/",
    "https://receiptmaster.org/app",
  ])("refuses to start production with FRONTEND_URL %p", (value) => {
    const result = envSchema.safeParse({ ...production, FRONTEND_URL: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toContainEqual([
      "FRONTEND_URL",
    ]);
  });

  it.each(["development", "test"])(
    "leaves %s free to omit it or point at a local frontend",
    (nodeEnv) => {
      for (const value of [undefined, "", "http://localhost:5173"]) {
        expect(
          envSchema.safeParse({
            ...base,
            NODE_ENV: nodeEnv,
            FRONTEND_URL: value,
          }).success,
        ).toBe(true);
      }
    },
  );
});

describe("explicit billing switch", () => {
  it("starts production without Creem configuration when billing is off or omitted", () => {
    const production = { ...base, ...publicOrigin, NODE_ENV: "production" };
    expect(
      envSchema.parse({ ...production, BILLING_ENABLED: "false" }),
    ).toMatchObject({ BILLING_ENABLED: false });
    expect(envSchema.parse(production)).toMatchObject({
      BILLING_ENABLED: false,
    });
    expect(
      envSchema.parse({
        ...production,
        BILLING_ENABLED: "false",
        CREEM_API_KEY: "",
        CREEM_WEBHOOK_SECRET: "",
        CREEM_PRO_PRODUCT_ID: "",
        CREEM_BUSINESS_PRODUCT_ID: "",
        CREEM_ENVIRONMENT: "",
      }),
    ).toMatchObject({ BILLING_ENABLED: false });
  });
  it.each(["yes", "0", "", 1])("rejects invalid billing flag %p", (value) => {
    expect(
      envSchema.safeParse({ ...base, BILLING_ENABLED: value }).success,
    ).toBe(false);
  });
});

describe("transactional email settings", () => {
  const production = { ...base, ...publicOrigin, NODE_ENV: "production" };
  const emailKeys = [
    "RESEND_API_KEY",
    "BREVO_API_KEY",
    "EMAIL_FROM",
    "EMAIL_REPLY_TO",
    "EMAIL_PRIMARY_PROVIDER",
    "EMAIL_RESEND_DAILY_CAP",
    "EMAIL_BREVO_DAILY_CAP",
  ];

  const valueOf = (parsed: object, key: string): unknown =>
    (parsed as Record<string, unknown>)[key];

  it("starts production with no email settings at all", () => {
    const parsed = envSchema.parse(production);
    for (const key of emailKeys) expect(valueOf(parsed, key)).toBeUndefined();
  });

  it("reads empty values as unset", () => {
    const empty = Object.fromEntries(emailKeys.map((key) => [key, ""]));
    const parsed = envSchema.parse({ ...production, ...empty });
    for (const key of emailKeys) expect(valueOf(parsed, key)).toBeUndefined();
  });

  it("never refuses to boot over a malformed email value", () => {
    const malformed = {
      EMAIL_FROM: "not an address <",
      EMAIL_REPLY_TO: "nobody",
      EMAIL_PRIMARY_PROVIDER: "postfix",
      EMAIL_RESEND_DAILY_CAP: "lots",
      EMAIL_BREVO_DAILY_CAP: "-3",
    };
    const parsed = envSchema.parse({ ...production, ...malformed });
    expect(parsed).toMatchObject(malformed);
  });

  it("keeps the configured values as given", () => {
    expect(
      envSchema.parse({
        ...production,
        RESEND_API_KEY: "re_test_value",
        EMAIL_FROM: "ReceiptMaster <no-reply@example.test>",
      }),
    ).toMatchObject({
      RESEND_API_KEY: "re_test_value",
      EMAIL_FROM: "ReceiptMaster <no-reply@example.test>",
    });
  });
});

describe("runtime integrations", () => {
  const production = { ...base, ...publicOrigin, NODE_ENV: "production" };
  const settings = {
    SENTRY_DSN: "backend",
    SENTRY_FRONTEND_DSN: "frontend",
    SENTRY_RELEASE: "release",
    CF_BEACON_TOKEN: "beacon",
    OPS_TELEGRAM_BOT_TOKEN: "bot",
    OPS_TELEGRAM_CHAT_ID: "chat",
  };

  it("allows missing and empty settings in production", () => {
    const keys = Object.keys(settings);
    const empty = Object.fromEntries(keys.map((key) => [key, ""]));
    for (const input of [production, { ...production, ...empty }]) {
      const parsed = envSchema.parse(input);
      for (const key of keys) expect(Reflect.get(parsed, key)).toBeUndefined();
      expect(parsed.ATTRIBUTION_ENABLED).toBe(false);
    }
  });

  it.each([
    ["", false],
    ["false", false],
    ["true", true],
  ] as const)(
    "parses attribution %p independently of billing",
    (flag, enabled) => {
      expect(
        envSchema.parse({
          ...production,
          ...settings,
          ATTRIBUTION_ENABLED: flag,
        }),
      ).toMatchObject({
        ...settings,
        BILLING_ENABLED: false,
        ATTRIBUTION_ENABLED: enabled,
      });
    },
  );

  it.each(["yes", "0", "TRUE", 1])("rejects attribution %p", (value) => {
    expect(
      envSchema.safeParse({ ...base, ATTRIBUTION_ENABLED: value }).success,
    ).toBe(false);
  });
});

describe("Google sign-in keys", () => {
  const production = { ...base, ...publicOrigin, NODE_ENV: "production" };
  const pair = {
    GOOGLE_OAUTH_CLIENT_ID: "client.apps.googleusercontent.com",
    GOOGLE_OAUTH_CLIENT_SECRET: "test-only-secret",
  };

  it("starts with neither key, both empty, or both set", () => {
    for (const input of [
      production,
      {
        ...production,
        GOOGLE_OAUTH_CLIENT_ID: "",
        GOOGLE_OAUTH_CLIENT_SECRET: "",
      },
    ]) {
      const parsed = envSchema.parse(input);
      expect(parsed.GOOGLE_OAUTH_CLIENT_ID).toBeUndefined();
      expect(parsed.GOOGLE_OAUTH_CLIENT_SECRET).toBeUndefined();
    }
    expect(envSchema.parse({ ...production, ...pair })).toMatchObject(pair);
  });

  it.each(Object.keys(pair))("refuses to start with only %s missing", (key) => {
    for (const missing of [undefined, "", "   "]) {
      const result = envSchema.safeParse({
        ...production,
        ...pair,
        [key]: missing,
      });
      expect(result.success).toBe(false);
      expect(result.error?.issues.map(({ message }) => message)).toContain(
        "Set both GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET, or neither",
      );
    }
  });
});

describe("advertising pixel ids", () => {
  const production = { ...base, ...publicOrigin, NODE_ENV: "production" };
  const ids = {
    META_PIXEL_ID: "123456789012345",
    GOOGLE_TAG_ID: "G-TEST12345",
    GOOGLE_ADS_SIGNUP_LABEL: "AbC-dEf_123",
  };

  it("starts without them, and reads empty values as unset", () => {
    const empty = Object.fromEntries(Object.keys(ids).map((key) => [key, ""]));
    for (const input of [production, { ...production, ...empty }]) {
      const parsed = envSchema.parse(input);
      for (const key of Object.keys(ids))
        expect(Reflect.get(parsed, key)).toBeUndefined();
    }
  });

  it("keeps valid ids, trimmed", () => {
    expect(
      envSchema.parse({
        ...production,
        ...ids,
        GOOGLE_TAG_ID: " AW-1234567890 ",
      }),
    ).toMatchObject({ ...ids, GOOGLE_TAG_ID: "AW-1234567890" });
  });

  it.each([
    ["META_PIXEL_ID", "1234"],
    ["META_PIXEL_ID", "12345abc"],
    ["META_PIXEL_ID", "1".repeat(21)],
    ["GOOGLE_TAG_ID", "UA-12345"],
    ["GOOGLE_TAG_ID", "G-abc12345"],
    ["GOOGLE_TAG_ID", "G-123"],
    ["GOOGLE_TAG_ID", "G-TEST12345<script>"],
    ["GOOGLE_ADS_SIGNUP_LABEL", "has space"],
    ["GOOGLE_ADS_SIGNUP_LABEL", "x".repeat(65)],
    ["GOOGLE_ADS_SIGNUP_LABEL", "label/1"],
  ])("refuses %s %p", (key, value) => {
    const result = envSchema.safeParse({ ...production, [key]: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path)).toContainEqual([key]);
  });
});

describe("own Start trial settings", () => {
  const production = { ...base, ...publicOrigin, NODE_ENV: "production" };

  it("defaults to enabled with a daily cap of 50, also for empty values", () => {
    for (const input of [
      production,
      { ...production, TRIAL_ENABLED: "", TRIAL_DAILY_CAP: "" },
    ]) {
      expect(envSchema.parse(input)).toMatchObject({
        TRIAL_ENABLED: true,
        TRIAL_DAILY_CAP: 50,
      });
    }
  });

  it.each([
    ["false", "0", false, 0],
    ["true", "200", true, 200],
  ] as const)(
    "parses TRIAL_ENABLED=%p and TRIAL_DAILY_CAP=%p",
    (flag, cap, enabled, dailyCap) => {
      expect(
        envSchema.parse({
          ...production,
          TRIAL_ENABLED: flag,
          TRIAL_DAILY_CAP: cap,
        }),
      ).toMatchObject({ TRIAL_ENABLED: enabled, TRIAL_DAILY_CAP: dailyCap });
    },
  );

  it.each([
    ["TRUE", true],
    [" False ", false],
    ["1", true],
    ["0", false],
    ["\tfalse\n", false],
    ["   ", true],
  ] as const)("reads TRIAL_ENABLED %p as %p", (flag, enabled) => {
    expect(
      envSchema.parse({ ...production, TRIAL_ENABLED: flag }),
    ).toMatchObject({ TRIAL_ENABLED: enabled });
  });

  it.each(["yes", "off", "2", "fals e", 1])(
    "rejects TRIAL_ENABLED %p",
    (value) => {
      expect(
        envSchema.safeParse({ ...base, TRIAL_ENABLED: value }).success,
      ).toBe(false);
    },
  );

  it.each(["-1", "1.5", "abc", "1e3", " 5", "1000001", "100001"])(
    "rejects TRIAL_DAILY_CAP %p",
    (value) => {
      expect(
        envSchema.safeParse({ ...base, TRIAL_DAILY_CAP: value }).success,
      ).toBe(false);
    },
  );
});
