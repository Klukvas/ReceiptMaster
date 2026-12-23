// Temporary seam: the dispatcher replaces the fetch with fields of getPublicConfig() once
// public-config.ts carries them (and then drops pixelsDormantIn, which assumes the strict
// four-key validator). Until then this is the only place that knows where the advertising
// pixel ids come from.
import type { PublicConfig } from "./api-types";
import { getPublicConfig } from "./public-config";

export interface AdPixelConfig {
  metaPixelId: string | null;
  googleTagId: string | null;
  googleAdsSignupLabel: string | null;
}

const dormant: AdPixelConfig = { metaPixelId: null, googleTagId: null, googleAdsSignupLabel: null };
const patterns: Record<keyof AdPixelConfig, RegExp> = {
  metaPixelId: /^\d{5,20}$/,
  googleTagId: /^(G|AW)-[A-Z0-9]{4,20}$/,
  googleAdsSignupLabel: /^[\w-]{1,64}$/,
};

function pick(value: unknown): AdPixelConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return dormant;
  const record = value as Record<string, unknown>;
  const field = (name: keyof AdPixelConfig) => {
    const raw = record[name];
    return typeof raw === "string" && patterns[name].test(raw) ? raw : null;
  };
  return {
    metaPixelId: field("metaPixelId"),
    googleTagId: field("googleTagId"),
    googleAdsSignupLabel: field("googleAdsSignupLabel"),
  };
}

/**
 * True when this public config already proves that no pixel id is set. The strict validator
 * accepts only the four known keys, so any accepted body carries no pixel fields; only the
 * all-off fallback (also returned for a body with extra keys) leaves the question open.
 */
function pixelsDormantIn(config: PublicConfig): boolean {
  return config.attributionEnabled ||
    [config.sentryDsn, config.cfBeaconToken, config.release].some((value) => value !== null);
}

async function load(): Promise<AdPixelConfig> {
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
    if (response.status !== 200) return dormant;
    return pick(await response.json());
  } catch {
    // Unreachable or malformed config keeps the pixels dormant.
    return dormant;
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<AdPixelConfig> | undefined;

// Waits for the shared config first: a normal body answers the question without a second
// request, and the two identical requests never race each other.
export function getAdPixelConfig(): Promise<AdPixelConfig> {
  if (typeof window === "undefined") return Promise.resolve(dormant);
  return pending ??= getPublicConfig().then((config) => pixelsDormantIn(config) ? dormant : load());
}
