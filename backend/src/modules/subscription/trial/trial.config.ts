import { ConfigService } from "@nestjs/config";

/** How long the own Start trial runs, as a PostgreSQL interval and in days for the docs. */
export const TRIAL_DAYS = 14;
export const TRIAL_INTERVAL = `${TRIAL_DAYS} days`;

/** At most this many trials start from one IPv4 address or IPv6 /64 in the window. */
export const TRIAL_IP_LIMIT = {
  limit: 3,
  windowSeconds: 24 * 60 * 60,
} as const;

export const DEFAULT_TRIAL_DAILY_CAP = 50;

export interface TrialSettings {
  readonly isEnabled: boolean;
  /** Grants per UTC day across all accounts. */
  readonly dailyCap: number;
}

/** Values arrive already validated by the env schema; the defaults cover a test config. */
export function readTrialSettings(config: ConfigService): TrialSettings {
  const enabled: unknown = config.get("TRIAL_ENABLED");
  const cap: unknown = config.get("TRIAL_DAILY_CAP");
  return {
    isEnabled: enabled !== false,
    dailyCap:
      typeof cap === "number" && Number.isInteger(cap) && cap >= 0
        ? cap
        : DEFAULT_TRIAL_DAILY_CAP,
  };
}
