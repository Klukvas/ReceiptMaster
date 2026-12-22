import type { PublicConfig } from "./api-types";

const disabled: PublicConfig = {
  sentryDsn: null,
  cfBeaconToken: null,
  release: null,
  attributionEnabled: false,
};

function isPublicConfig(value: unknown): value is PublicConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const config = value as Record<string, unknown>;
  return Object.keys(config).length === 4 &&
    typeof config.attributionEnabled === "boolean" &&
    ["sentryDsn", "cfBeaconToken", "release"].every(
      (key) => config[key] === null || typeof config[key] === "string",
    );
}

async function load(): Promise<PublicConfig> {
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
    if (response.status !== 200) return disabled;
    const value: unknown = await response.json();
    return isPublicConfig(value) ? value : disabled;
  } catch {
    return disabled;
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<PublicConfig> | undefined;

export function getPublicConfig(): Promise<PublicConfig> {
  if (typeof window === "undefined") return Promise.resolve(disabled);
  return pending ??= load();
}
