import { getAdPixelConfig } from "./ad-pixel-config";
import { isPublicPath } from "./analytics";
import type { SignupAttribution } from "./api-types";
import { adPixelsConfigured, getConsent, subscribeConsent } from "./consent";
import { getPublicConfig } from "./public-config";

const key = "rm.attribution.v1";
const lifetime = 90 * 24 * 60 * 60 * 1000;
const fields = {
  utmSource: "utm_source",
  utmMedium: "utm_medium",
  utmCampaign: "utm_campaign",
  utmContent: "utm_content",
  utmTerm: "utm_term",
  ref: "ref",
} as const;
const campaigns = Object.keys(fields) as (keyof typeof fields)[];
let registered = false;

function externalOrigin(value: unknown) {
  if (typeof value !== "string" || !value) return;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) &&
        url.origin !== window.location.origin && url.origin.length <= 255)
      return url.origin;
  } catch {
    // A malformed referrer does not invalidate the landing.
  }
}

// Rebuild the allowlisted object even for records read from browser storage.
function sanitize(value: Record<string, unknown>): SignupAttribution | undefined {
  const path = value.landingPath;
  if (typeof path !== "string" || !isPublicPath(path)) return;
  const result: SignupAttribution = { landingPath: path };
  const origin = externalOrigin(value.referrerOrigin);
  if (origin) result.referrerOrigin = origin;
  for (const field of campaigns) {
    const raw = value[field];
    if (typeof raw !== "string") continue;
    const clean = raw.replace(/[\p{Cc}\p{Cs}]/gu, "").trim();
    // Match the server's UTF-16 limit and drop any surrogate split by the cut.
    if (clean) result[field] = clean.slice(0, 128).replace(/\p{Cs}$/u, "").trimEnd();
  }
  return result;
}

function readRecord(raw: string | null): SignupAttribution | undefined {
  if (!raw) return;
  try {
    const record = JSON.parse(raw);
    const age = Date.now() - record?.at;
    if (Number.isFinite(record?.at) && age >= 0 && age < lifetime)
      return sanitize(record);
  } catch {
    // Ignore malformed JSON.
  }
}

export async function registrationAttribution(): Promise<SignupAttribution | undefined> {
  // On public entries, boot captures the first touch on this same promise before we read it.
  // Bound only signup's wait, leaving the shared request running for other consumers.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const config = await Promise.race([
      getPublicConfig(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1200);
      }),
    ]);
    if (!config?.attributionEnabled || registered) return;
    return readRecord(window.localStorage.getItem(key));
  } catch {
    // Config or storage may be unavailable.
  } finally {
    clearTimeout(timer);
  }
}

export function startAttribution(url: URL | undefined, referrer: string) {
  // Config can arrive after successful signup, before the document unloads.
  if (registered || !url) return;
  try {
    if (readRecord(window.localStorage.getItem(key))) return;
    const values: Record<string, unknown> = {
      landingPath: url.pathname,
      referrerOrigin: referrer,
    };
    for (const field of campaigns) values[field] = url.searchParams.get(fields[field]);
    const attribution = sanitize(values);
    if (attribution)
      window.localStorage.setItem(key, JSON.stringify({ at: Date.now(), ...attribution }));
  } catch {
    // Registration works without storage.
  }
}

/**
 * While the consent banner is active (a pixel id is set), the first touch is stored only after
 * the visitor accepts (EDPB Guidelines 2/2023 treat localStorage like cookies). The landing is
 * kept in memory until then and dropped on rejection. Dormant: the pixel config settles in the
 * same task as the public config, so the capture runs as before.
 */
export function startConsentedAttribution(url: URL | undefined, referrer: string) {
  void getAdPixelConfig().then((pixels) => {
    if (!adPixelsConfigured(pixels)) {
      startAttribution(url, referrer);
      return;
    }
    const decided = getConsent();
    if (decided) {
      if (decided.ads) startAttribution(url, referrer);
      return;
    }
    const stop = subscribeConsent(() => {
      const decision = getConsent();
      if (!decision) return;
      stop();
      if (decision.ads) startAttribution(url, referrer);
    });
  });
}

export function clearAttribution() {
  registered = true;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // A successful signup must still complete.
  }
}
