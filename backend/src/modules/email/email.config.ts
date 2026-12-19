import { isDeliverableAddress } from "./email-address";
import { EMAIL_PROVIDERS, type EmailProviderName } from "./email.types";

export const EMAIL_ENV_KEYS = [
  "RESEND_API_KEY",
  "BREVO_API_KEY",
  "EMAIL_FROM",
  "EMAIL_REPLY_TO",
  "EMAIL_PRIMARY_PROVIDER",
  "EMAIL_RESEND_DAILY_CAP",
  "EMAIL_BREVO_DAILY_CAP",
] as const;
export type EmailEnvKey = (typeof EMAIL_ENV_KEYS)[number];
export type EmailEnv = Readonly<Partial<Record<EmailEnvKey, string>>>;

/** Free-tier daily allowances (Resend 100, Brevo 300). */
export const DEFAULT_DAILY_CAPS: Readonly<Record<EmailProviderName, number>> = {
  resend: 100,
  brevo: 300,
};
const MAX_DAILY_CAP = 1_000_000;
const DEFAULT_PRIMARY: EmailProviderName = "resend";

const API_KEY_ENV: Readonly<Record<EmailProviderName, EmailEnvKey>> = {
  resend: "RESEND_API_KEY",
  brevo: "BREVO_API_KEY",
};
const DAILY_CAP_ENV: Readonly<Record<EmailProviderName, EmailEnvKey>> = {
  resend: "EMAIL_RESEND_DAILY_CAP",
  brevo: "EMAIL_BREVO_DAILY_CAP",
};

// A display name is sent unquoted in Resend's "Name <address>", so characters that would need
// quoting or could start another header are refused instead of escaped.
const DISPLAY_NAME = /^[^<>"\\,;:\r\n]{1,100}$/;
const FROM_WITH_NAME = /^(.+?)\s*<([^<>]+)>$/;
// `"Name" <address>` is the usual way to write a sender in an env file; the quotes are syntax.
const SURROUNDING_QUOTES = /^"(.*)"$/;

export interface EmailSenderIdentity {
  readonly email: string;
  readonly name: string | null;
}

export interface EmailProviderCredentials {
  readonly name: EmailProviderName;
  readonly apiKey: string;
}

export type DormantReason = "no_api_key" | "no_from" | "invalid_from";

export type EmailConfig =
  | {
      readonly status: "enabled";
      readonly from: EmailSenderIdentity;
      readonly replyTo: string | null;
      /** Try order, primary first. Only providers with a key. */
      readonly providers: readonly EmailProviderCredentials[];
      readonly dailyCaps: Readonly<Record<EmailProviderName, number>>;
    }
  | {
      readonly status: "dormant";
      readonly reason: DormantReason;
      readonly dailyCaps: Readonly<Record<EmailProviderName, number>>;
    };

/** A value that was set but could not be used. Names the key only, never the value. */
export interface EmailConfigProblem {
  readonly key: EmailEnvKey;
  readonly problem: string;
}

export interface ResolvedEmailConfig {
  readonly config: EmailConfig;
  readonly problems: readonly EmailConfigProblem[];
}

const valueOf = (env: EmailEnv, key: EmailEnvKey): string | undefined => {
  const value = env[key]?.trim();
  return value ? value : undefined;
};

const unquoted = (name: string): string =>
  name.replace(SURROUNDING_QUOTES, "$1").trim();

export function parseSenderIdentity(value: string): EmailSenderIdentity | null {
  const named = FROM_WITH_NAME.exec(value);
  const name = named ? unquoted(named[1].trim()) : null;
  const email = (named ? named[2] : value).trim();
  if (name !== null && !DISPLAY_NAME.test(name)) return null;
  return isDeliverableAddress(email) ? { email, name } : null;
}

function resolvePrimary(env: EmailEnv, problems: EmailConfigProblem[]) {
  const value = valueOf(env, "EMAIL_PRIMARY_PROVIDER")?.toLowerCase();
  if (value === undefined) return DEFAULT_PRIMARY;
  const known = EMAIL_PROVIDERS.find((name) => name === value);
  if (known) return known;
  problems.push({
    key: "EMAIL_PRIMARY_PROVIDER",
    problem: `must be one of ${EMAIL_PROVIDERS.join(", ")}`,
  });
  return DEFAULT_PRIMARY;
}

function resolveDailyCaps(env: EmailEnv, problems: EmailConfigProblem[]) {
  const capOf = (provider: EmailProviderName): number => {
    const key = DAILY_CAP_ENV[provider];
    const value = valueOf(env, key);
    if (value === undefined) return DEFAULT_DAILY_CAPS[provider];
    const cap = /^\d+$/.test(value) ? Number(value) : NaN;
    if (cap >= 1 && cap <= MAX_DAILY_CAP) return cap;
    problems.push({ key, problem: "must be a whole number from 1" });
    return DEFAULT_DAILY_CAPS[provider];
  };
  return { resend: capOf("resend"), brevo: capOf("brevo") };
}

function resolveReplyTo(env: EmailEnv, problems: EmailConfigProblem[]) {
  const value = valueOf(env, "EMAIL_REPLY_TO");
  if (value === undefined) return null;
  if (isDeliverableAddress(value)) return value;
  problems.push({ key: "EMAIL_REPLY_TO", problem: "must be one address" });
  return null;
}

function resolveProviders(
  env: EmailEnv,
  primary: EmailProviderName,
): EmailProviderCredentials[] {
  const order = [
    primary,
    ...EMAIL_PROVIDERS.filter((name) => name !== primary),
  ];
  return order
    .map((name) => ({ name, apiKey: valueOf(env, API_KEY_ENV[name]) }))
    .filter((provider): provider is EmailProviderCredentials =>
      Boolean(provider.apiKey),
    );
}

/**
 * Never throws: a missing or malformed value leaves email dormant (or falls back to a default)
 * and is reported as a problem, because no email setting may stop the app from booting.
 */
export function resolveEmailConfig(env: EmailEnv): ResolvedEmailConfig {
  const problems: EmailConfigProblem[] = [];
  const primary = resolvePrimary(env, problems);
  const dailyCaps = resolveDailyCaps(env, problems);
  const replyTo = resolveReplyTo(env, problems);
  const providers = resolveProviders(env, primary);
  const fromValue = valueOf(env, "EMAIL_FROM");
  const from = fromValue === undefined ? null : parseSenderIdentity(fromValue);
  if (fromValue !== undefined && from === null)
    problems.push({
      key: "EMAIL_FROM",
      problem: 'must be "address" or "Name <address>"',
    });

  const dormant = (reason: DormantReason): ResolvedEmailConfig => ({
    config: { status: "dormant", reason, dailyCaps },
    problems,
  });
  if (providers.length === 0) return dormant("no_api_key");
  if (fromValue === undefined) return dormant("no_from");
  if (from === null) return dormant("invalid_from");
  return {
    config: { status: "enabled", from, replyTo, providers, dailyCaps },
    problems,
  };
}

export function formatSenderIdentity(identity: EmailSenderIdentity): string {
  return identity.name
    ? `${identity.name} <${identity.email}>`
    : identity.email;
}
