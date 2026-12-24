import { useEffect, useState } from "react";
import { getAdPixelConfig, type AdPixelConfig } from "./ad-pixel-config";
import { isPublicVisit } from "./analytics";

// One category, "analytics and advertising" (plan B2-D5). Raising the version asks everyone again.
export const CONSENT_VERSION = 1;

export interface ConsentRecord {
  readonly ads: boolean;
  readonly version: number;
  readonly at: number;
}

const key = "rm.consent.v1";
const changeEvent = "rm:consent-change";
const settingsEvent = "rm:consent-settings";
const pixelCookie = /^(_fbp|_ga|_ga_.+|_gcl_.+)$/;

// Holds the choice for this tab only when the browser refuses to store it (private mode).
let sessionOnly: ConsentRecord | undefined;

function parse(raw: string | null): ConsentRecord | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value))
      return null;
    const { ads, version, at } = value as Record<string, unknown>;
    if (typeof ads !== "boolean" || version !== CONSENT_VERSION) return null;
    if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
    return { ads, version, at };
  } catch {
    // A malformed record counts as no decision.
    return null;
  }
}

export function getConsent(): ConsentRecord | null {
  if (sessionOnly) return sessionOnly;
  try {
    return parse(window.localStorage.getItem(key));
  } catch {
    // Storage is blocked: nothing was ever stored, so the visitor has not decided.
    return null;
  }
}

export function hasDecided(): boolean {
  return getConsent() !== null;
}

function expire(name: string, domain?: string) {
  const scope = domain ? `; domain=${domain}` : "";
  document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/${scope}`;
}

// Best effort: the pixels set their cookies on the site's registrable domain, which the
// browser does not reveal, so expire each name on the host and on every parent domain.
function deletePixelCookies() {
  const names = document.cookie
    .split(";")
    .map((part) => part.split("=")[0].trim())
    .filter((name) => pixelCookie.test(name));
  const labels = window.location.hostname.split(".");
  const domains = labels
    .slice(0, -1)
    .map((_, index) => labels.slice(index).join("."));
  for (const name of names) {
    expire(name);
    for (const domain of domains) {
      expire(name, domain);
      expire(name, "." + domain);
    }
  }
}

export function setConsent(ads: boolean): void {
  const previous = getConsent();
  const record: ConsentRecord = {
    ads,
    version: CONSENT_VERSION,
    at: Date.now(),
  };
  try {
    window.localStorage.setItem(key, JSON.stringify(record));
    sessionOnly = undefined;
  } catch {
    // Private mode or a full quota: keep the choice for this tab so the banner closes.
    sessionOnly = record;
  }
  window.dispatchEvent(new Event(changeEvent));
  if (previous?.ads && !ads) {
    deletePixelCookies();
    // Loaded pixel scripts cannot be unloaded; a fresh document starts without them.
    window.location.reload();
  }
}

/** Calls `callback` when the choice changes in this tab or in another one. */
export function subscribeConsent(callback: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) callback();
  };
  window.addEventListener(changeEvent, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(changeEvent, callback);
    window.removeEventListener("storage", onStorage);
  };
}

/** Re-opens the banner with the current choice, e.g. from the footer's "Cookie settings". */
export function openConsentSettings(): void {
  window.dispatchEvent(new Event(settingsEvent));
}

export function subscribeConsentSettings(callback: () => void): () => void {
  window.addEventListener(settingsEvent, callback);
  return () => window.removeEventListener(settingsEvent, callback);
}

const locationListeners = new Set<() => void>();
let watchingLocation = false;

function notifyLocation() {
  for (const listener of locationListeners) listener();
}

// One watcher per document, shared by the banner and the pixels, so history is wrapped once.
function watchLocation() {
  if (watchingLocation) return;
  watchingLocation = true;
  const navigation = "navigation" in window && window.navigation;
  if (
    navigation instanceof EventTarget &&
    "oncurrententrychange" in navigation
  ) {
    navigation.addEventListener("currententrychange", notifyLocation);
    return;
  }
  const { history } = window;
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    const wrapped: History[typeof method] = (...args) => {
      original.apply(history, args);
      notifyLocation();
    };
    history[method] = wrapped;
  }
  window.addEventListener("popstate", notifyLocation);
  window.addEventListener("hashchange", notifyLocation);
}

/** Calls `callback` after every client-side navigation (router push, replace, back, forward). */
export function subscribeLocation(callback: () => void): () => void {
  watchLocation();
  locationListeners.add(callback);
  return () => {
    locationListeners.delete(callback);
  };
}

const onPublicPage = () => isPublicVisit(new URL(window.location.href));

/** True while the current page is public; re-evaluated on SPA navigation. */
export function usePublicPage(): boolean {
  const [isPublic, setIsPublic] = useState(onPublicPage);
  useEffect(() => subscribeLocation(() => setIsPublic(onPublicPage())), []);
  return isPublic;
}

export function adPixelsConfigured(config: AdPixelConfig): boolean {
  return Boolean(config.metaPixelId || config.googleTagId);
}

/** False until the config arrives, and while no pixel id is set (dormant). */
export function useAdPixelsConfigured(): boolean {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    let live = true;
    void getAdPixelConfig().then((config) => {
      if (live) setConfigured(adPixelsConfigured(config));
    });
    return () => {
      live = false;
    };
  }, []);
  return configured;
}
