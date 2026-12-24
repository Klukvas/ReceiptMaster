// The one place the advertising code learns the pixel ids. public-config.ts validates them
// against the allowed shapes and reports null for anything else.
import { getFeatureFlags } from "./public-config";

export interface AdPixelConfig {
  metaPixelId: string | null;
  googleTagId: string | null;
  googleAdsSignupLabel: string | null;
}

const dormant: AdPixelConfig = { metaPixelId: null, googleTagId: null, googleAdsSignupLabel: null };

export function getAdPixelConfig(): Promise<AdPixelConfig> {
  if (typeof window === "undefined") return Promise.resolve(dormant);
  return getFeatureFlags().then(
    ({ metaPixelId, googleTagId, googleAdsSignupLabel }) => ({ metaPixelId, googleTagId, googleAdsSignupLabel }),
    // Unreachable or malformed config keeps the pixels dormant.
    () => dormant,
  );
}
