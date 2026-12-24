import { z } from "zod";

// Customers open links built from this value. A wrong one raises no error on the server,
// so production refuses to start with anything but the bare https origin they can reach.
const isPublicOrigin = (value: string | undefined): boolean => {
  if (!value || !URL.canParse(value)) return false;
  const { protocol, hostname, origin } = new URL(value);
  return protocol === "https:" && hostname !== "localhost" && origin === value;
};

const optionalSetting = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().optional(),
);

// These ids reach every visitor's browser through /public-config, so a malformed one is a
// deploy mistake caught at boot rather than a script tag built from it.
const optionalMatching = (pattern: RegExp) =>
  z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z.string().regex(pattern).optional(),
  );

const GOOGLE_OAUTH_KEYS = [
  "GOOGLE_OAUTH_CLIENT_ID",
  "GOOGLE_OAUTH_CLIENT_SECRET",
] as const;

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    PORT: z.coerce.number().default(3000),

    // Database
    DB_HOST: z.string().default("localhost"),
    DB_PORT: z.coerce.number().default(5432),
    DB_USERNAME: z.string().default("postgres"),
    DB_PASSWORD: z.string().default("postgres"),
    DB_NAME: z.string().default("market_db"),
    DB_POOL_MAX: z.coerce.number().default(20),
    DB_POOL_MIN: z.coerce.number().default(2),

    // Redis
    REDIS_HOST: z.string().default("localhost"),
    REDIS_PORT: z.coerce.number().default(6379),

    // Auto migrations
    AUTO_RUN_MIGRATIONS: z.preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean().default(true),
    ),

    // API
    API_PREFIX: z.string().default("api/v1"),
    API_KEY: z.string().optional(),

    // CORS (comma-separated list of allowed origins)
    CORS_ORIGINS: z.string().optional(),

    // JWT
    JWT_SECRET: z.string().min(32),
    JWT_EXPIRES_IN: z.string().default("24h"),

    // Receipt generation (URLs for generated PDFs)
    RECEIPT_BASE_URL: z.string().default("http://localhost:3000"),

    // Object Storage (Hetzner Object Storage)
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
    AWS_REGION: z.string().default("fsn1"),
    S3_ENDPOINT: z.string().optional(),
    LOGOS_BUCKET: z.string().optional(),
    RECEIPTS_BUCKET: z.string().optional(),
    TEMP_BUCKET: z.string().optional(),

    // Telegram Bot
    TELEGRAM_BOT_TOKEN: z.string().optional(),
    TELEGRAM_BOT_OWNER_USER_ID: z.string().uuid().optional(),
    TELEGRAM_WEBHOOK_SECRET: z.string().optional(),

    OPS_TELEGRAM_BOT_TOKEN: optionalSetting,
    OPS_TELEGRAM_CHAT_ID: optionalSetting,

    // Runtime integrations are independent of billing.
    SENTRY_DSN: optionalSetting,
    SENTRY_FRONTEND_DSN: optionalSetting,
    SENTRY_RELEASE: optionalSetting,
    CF_BEACON_TOKEN: optionalSetting,
    ATTRIBUTION_ENABLED: z.preprocess((value) => {
      if (value === "true") return true;
      if (value === "false" || value === "") return false;
      return value;
    }, z.boolean().default(false)),

    // Own Start trial: the kill switch defaults to on. Operators type this one by hand in
    // an emergency, so true/false/1/0 count in any case and around spaces; empty is the default.
    TRIAL_ENABLED: z.preprocess((value) => {
      if (typeof value !== "string") return value;
      const flag = value.trim().toLowerCase();
      if (flag === "") return undefined;
      if (flag === "true" || flag === "1") return true;
      if (flag === "false" || flag === "0") return false;
      return value;
    }, z.boolean().default(true)),
    // Trials granted per UTC day across all accounts; 0 grants none.
    TRIAL_DAILY_CAP: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z
        .union([z.number(), z.string().regex(/^\d{1,6}$/)])
        .pipe(z.coerce.number().int().min(0).max(100_000))
        .default(50),
    ),

    // Explicit release capability, independent of whether credentials happen to exist.
    BILLING_ENABLED: z.preprocess(
      (value) => (value === "true" ? true : value === "false" ? false : value),
      z.boolean().default(false),
    ),

    // Creem billing
    CREEM_API_KEY: z.string().optional(),
    CREEM_WEBHOOK_SECRET: z.string().optional(),
    CREEM_PRO_PRODUCT_ID: z.string().optional(),
    CREEM_BUSINESS_PRODUCT_ID: z.string().optional(),
    CREEM_ENVIRONMENT: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(["test", "production"]).optional(),
    ),
    FRONTEND_URL: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.string().url().optional(),
    ),

    // Transactional email. Plain optional strings on purpose: no email value may stop the app
    // from booting. The email module validates them and stays dormant when they are unusable.
    RESEND_API_KEY: optionalSetting,
    BREVO_API_KEY: optionalSetting,
    EMAIL_FROM: optionalSetting,
    EMAIL_REPLY_TO: optionalSetting,
    EMAIL_PRIMARY_PROVIDER: optionalSetting,
    EMAIL_RESEND_DAILY_CAP: optionalSetting,
    EMAIL_BREVO_DAILY_CAP: optionalSetting,

    // Google sign-in stays dormant (routes 404, button hidden) until both are set.
    GOOGLE_OAUTH_CLIENT_ID: optionalSetting,
    GOOGLE_OAUTH_CLIENT_SECRET: optionalSetting,

    // Advertising pixels stay dormant (no banner, no script) until an id is set.
    META_PIXEL_ID: optionalMatching(/^\d{5,20}$/),
    GOOGLE_TAG_ID: optionalMatching(/^(G|AW)-[A-Z0-9]{4,20}$/),
    GOOGLE_ADS_SIGNUP_LABEL: optionalMatching(/^[\w-]{1,64}$/),
  })
  .superRefine((config, context) => {
    const googleKeysSet = GOOGLE_OAUTH_KEYS.filter((key) =>
      config[key]?.trim(),
    );
    if (googleKeysSet.length === 1)
      for (const key of GOOGLE_OAUTH_KEYS)
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message:
            "Set both GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET, or neither",
        });
  })
  .superRefine((config, context) => {
    if (config.NODE_ENV !== "production") return;
    if (!isPublicOrigin(config.FRONTEND_URL))
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["FRONTEND_URL"],
        message: "Must be the public https origin in production",
      });
    if (!config.BILLING_ENABLED) return;
    for (const key of [
      "CREEM_API_KEY",
      "CREEM_WEBHOOK_SECRET",
      "CREEM_PRO_PRODUCT_ID",
      "CREEM_BUSINESS_PRODUCT_ID",
    ] as const) {
      if (!config[key]?.trim())
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: "Required in production",
        });
    }
    if (config.CREEM_ENVIRONMENT !== "production")
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CREEM_ENVIRONMENT"],
        message: "Must explicitly be production",
      });
  });

export type EnvConfig = z.infer<typeof envSchema>;
