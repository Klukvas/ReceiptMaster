import type { PublicConfig } from "./api-types";

/** Fields added for Google sign-in and the advertising pixels. Off when the backend omits them. */
export interface FeatureFlags {
  googleSignIn: boolean;
  emailLive: boolean;
  metaPixelId: string | null;
  googleTagId: string | null;
  googleAdsSignupLabel: string | null;
}

interface LoadedConfig {
  base: PublicConfig;
  features: FeatureFlags;
}

const disabled: PublicConfig = {
  sentryDsn: null,
  cfBeaconToken: null,
  release: null,
  attributionEnabled: false,
};

const featuresOff: FeatureFlags = {
  googleSignIn: false,
  emailLive: false,
  metaPixelId: null,
  googleTagId: null,
  googleAdsSignupLabel: null,
};

const nothingLoaded: LoadedConfig = { base: disabled, features: featuresOff };

const BASE_KEYS = ["sentryDsn", "cfBeaconToken", "release", "attributionEnabled"];
const FLAG_KEYS = ["googleSignIn", "emailLive"];
// The ids end up in script URLs, so anything outside these shapes is treated as unset.
const ID_PATTERNS = {
  metaPixelId: /^\d{5,20}$/,
  googleTagId: /^(G|AW)-[A-Z0-9]{4,20}$/,
  googleAdsSignupLabel: /^[\w-]{1,64}$/,
} as const;
const KNOWN_KEYS = new Set<string>([...BASE_KEYS, ...FLAG_KEYS, ...Object.keys(ID_PATTERNS)]);

function isPublicConfig(config: Record<string, unknown>): boolean {
  return BASE_KEYS.every((key) => key in config) &&
    Object.keys(config).every((key) => KNOWN_KEYS.has(key)) &&
    typeof config.attributionEnabled === "boolean" &&
    ["sentryDsn", "cfBeaconToken", "release"].every(
      (key) => config[key] === null || typeof config[key] === "string",
    );
}

const idOf = (config: Record<string, unknown>, key: keyof typeof ID_PATTERNS): string | null => {
  const value = config[key];
  return typeof value === "string" && ID_PATTERNS[key].test(value) ? value : null;
};

// The base shape stays strict, as before: any deviation turns Sentry, the beacon and
// attribution off together. The newer fields are judged one by one and only ever switch their
// own feature off, so an older backend or one bad id never disables the base settings.
function parse(value: unknown): LoadedConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return nothingLoaded;
  const config = value as Record<string, unknown>;
  const base: PublicConfig = isPublicConfig(config)
    ? {
      sentryDsn: config.sentryDsn as string | null,
      cfBeaconToken: config.cfBeaconToken as string | null,
      release: config.release as string | null,
      attributionEnabled: config.attributionEnabled as boolean,
    }
    : disabled;
  return {
    base,
    features: {
      googleSignIn: config.googleSignIn === true,
      emailLive: config.emailLive === true,
      metaPixelId: idOf(config, "metaPixelId"),
      googleTagId: idOf(config, "googleTagId"),
      googleAdsSignupLabel: idOf(config, "googleAdsSignupLabel"),
    },
  };
}

async function load(): Promise<LoadedConfig> {
  const base = import.meta.env.VITE_API_URL || "http://localhost:3000/api/v1";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(base.replace(/\/$/, "") + "/public-config", {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status !== 200) return nothingLoaded;
    return parse(await response.json());
  } catch {
    return nothingLoaded;
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<LoadedConfig> | undefined;

// One request per document serves both getters.
function loadOnce(): Promise<LoadedConfig> {
  if (typeof window === "undefined") return Promise.resolve(nothingLoaded);
  return pending ??= load();
}

/** Sentry, the beacon and attribution: all off unless the whole base shape is valid. */
export function getPublicConfig(): Promise<PublicConfig> {
  return loadOnce().then(({ base }) => base);
}

/** Google sign-in, email and pixel settings, each off unless its own field is valid. */
export function getFeatureFlags(): Promise<FeatureFlags> {
  return loadOnce().then(({ features }) => features);
}
