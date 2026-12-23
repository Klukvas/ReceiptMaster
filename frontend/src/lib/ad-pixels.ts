import { getAdPixelConfig, type AdPixelConfig } from "./ad-pixel-config";
import { isPublicVisit } from "./analytics";
import { adPixelsConfigured, getConsent, subscribeConsent, subscribeLocation } from "./consent";

// Meta Pixel and Google tag load only after the visitor accepts, and only on public pages
// (plan B2-D6). They never receive user data or attribution; page views are sent by hand.
const metaScript = "https://connect.facebook.net/en_US/fbevents.js";
const googleScript = "https://www.googletagmanager.com/gtag/js?id=";

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue: unknown[][];
  push: Fbq;
  loaded: boolean;
  version: string;
  disablePushState?: boolean;
};

declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

let started = false;
let loaded = false;
let config: AdPixelConfig | undefined;
let lastPath: string | undefined;

function appendScript(src: string) {
  const script = document.createElement("script");
  script.src = src;
  script.async = true;
  document.head.appendChild(script);
}

function loadMeta(id: string) {
  if (!window.fbq) {
    const fbq: Fbq = ((...args: unknown[]) => {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    }) as Fbq;
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    window.fbq = fbq;
    window._fbq ??= fbq;
  }
  // Without these, Meta collects button and form data and reports router pushes itself.
  window.fbq("set", "autoConfig", false, id);
  window.fbq.disablePushState = true;
  window.fbq("init", id);
  appendScript(metaScript);
}

function loadGoogle(id: string) {
  window.dataLayer ??= [];
  window.gtag ??= function gtag() {
    // gtag.js reads the Arguments object itself; an array copy is ignored.
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer?.push(arguments);
  };
  const scopes = ["ad_storage", "analytics_storage", "ad_user_data", "ad_personalization"];
  const consent = (state: string) => Object.fromEntries(scopes.map((scope) => [scope, state]));
  // The tag loads only after acceptance, so the denied default is replaced at once.
  window.gtag("consent", "default", consent("denied"));
  window.gtag("consent", "update", consent("granted"));
  window.gtag("js", new Date());
  window.gtag("config", id, { send_page_view: false, allow_google_signals: false });
  appendScript(googleScript + encodeURIComponent(id));
}

function sendPageView() {
  const url = new URL(window.location.href);
  if (!loaded || !config || !isPublicVisit(url) || url.pathname === lastPath) return;
  lastPath = url.pathname;
  if (config.metaPixelId) window.fbq?.("track", "PageView");
  if (config.googleTagId)
    window.gtag?.("event", "page_view", {
      // Origin and path only: no query or fragment can carry a token or campaign data.
      page_location: url.origin + url.pathname,
      page_path: url.pathname,
      page_title: document.title,
    });
}

function loadIfAllowed() {
  if (loaded || !config || !getConsent()?.ads || !isPublicVisit(new URL(window.location.href))) return;
  loaded = true;
  if (config.metaPixelId) loadMeta(config.metaPixelId);
  if (config.googleTagId) loadGoogle(config.googleTagId);
  sendPageView();
}

function onLocationChange() {
  if (isPublicVisit(new URL(window.location.href))) {
    if (loaded) sendPageView();
    else loadIfAllowed();
  } else if (loaded) {
    // The tags watch history on their own. A fresh document keeps private pages free of them.
    window.location.reload();
  }
}

/** Starts the pixels once per document. Nothing loads while dormant or without consent. */
export function initAdPixels(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  void getAdPixelConfig().then((pixels) => {
    if (!adPixelsConfigured(pixels)) return;
    config = pixels;
    loadIfAllowed();
    subscribeConsent(() => {
      if (getConsent()?.ads) loadIfAllowed();
      // Withdrawn in another tab: this document still runs the scripts.
      else if (loaded) window.location.reload();
    });
    subscribeLocation(onLocationChange);
  });
}

export function adPixelsLoaded(): boolean {
  return loaded;
}

/**
 * Reports a completed registration: a Google Ads conversion (only for an `AW-` tag with a
 * signup label) and Meta's CompleteRegistration. No user data, no value. Call it right after
 * a successful signup, before navigating; it is a no-op without loaded pixels and never throws.
 */
export function trackSignUp(): void {
  if (!loaded || !config) return;
  try {
    const { googleTagId, googleAdsSignupLabel, metaPixelId } = config;
    if (googleTagId?.startsWith("AW-") && googleAdsSignupLabel)
      window.gtag?.("event", "conversion", { send_to: `${googleTagId}/${googleAdsSignupLabel}` });
    if (metaPixelId) window.fbq?.("track", "CompleteRegistration");
  } catch (error) {
    // A broken third-party script must not fail the signup that just succeeded.
    console.error("Reporting the signup to the ad pixels failed:", error);
  }
}

/**
 * After sign-in or signup on a page where the pixels run, enters the app with a full page
 * load so the scripts never see private pages. Returns false when no pixels are loaded: the
 * caller then navigates with its router as before.
 */
export function navigateAfterAuth(path: string): boolean {
  if (!loaded) return false;
  const safe = /^\/(?![/\\])/.test(path) ? path : "/dashboard";
  window.location.assign(safe);
  return true;
}
