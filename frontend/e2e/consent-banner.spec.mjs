// Consent banner and advertising pixels (Meta Pixel, Google tag). Pixels must never load
// while dormant, before Accept, after Reject, or on any private page; the banner gives
// Accept and Reject equal weight; withdrawal deletes the pixel cookies and reloads.
// The pixel hosts are intercepted with stubs that record what the app hands them.

import { BASE_URL, createState, installApiMocks, withPage } from "./support/harness.mjs";
import { Results, waitFor } from "./support/runner.mjs";

const META_ID = "123456789012345";
const GOOGLE_ID = "G-TEST12345";
const BASE_CONFIG = { sentryDsn: null, release: null, cfBeaconToken: null, attributionEnabled: true };
const ACTIVE = { ...BASE_CONFIG, metaPixelId: META_ID, googleTagId: GOOGLE_ID };
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 375, height: 740 };
const CONSENT_KEY = "rm.consent.v1";
const PIXEL_HOSTS = ["connect.facebook.net", "www.googletagmanager.com"];

// Copies what the app queued before the script arrived, then records every later call.
const META_STUB = `(() => {
  const fbq = window.fbq;
  window.metaStub = { disablePushState: fbq.disablePushState, calls: fbq.queue.map((args) => Array.from(args)) };
  fbq.callMethod = (...args) => window.metaStub.calls.push(args);
})();`;
const GOOGLE_STUB = "window.googleStubLoaded = true;";

const accepted = (ads) => JSON.stringify({ ads, version: 1, at: Date.now() });

const fixture = ({ config = ACTIVE, viewport = DESKTOP, consent, cookies } = {}, run) =>
  withPage({ viewport }, async (page) => {
    page.setDefaultTimeout(10000);
    const state = createState();
    state.handlers.push(async (route, request, json) => {
      if (request.path === "/public-config") {
        await json(route, config);
        return true;
      }
      if (request.path === "/auth/login" && request.method === "POST") {
        await json(route, { user: { id: "user-1", email: "e2e@example.com", role: "user" },
          access_token: "e2e-token", refresh_token: "e2e-refresh" });
        return true;
      }
      return false;
    });
    await installApiMocks(page, state, { signedIn: false });
    const pixelRequests = [];
    page.on("request", (request) => {
      if (PIXEL_HOSTS.includes(new URL(request.url()).hostname)) pixelRequests.push(request.url());
    });
    await page.route("https://connect.facebook.net/**", (route) =>
      route.fulfill({ contentType: "application/javascript", body: META_STUB }));
    await page.route("https://www.googletagmanager.com/**", (route) =>
      route.fulfill({ contentType: "application/javascript", body: GOOGLE_STUB }));
    if (consent !== undefined)
      await page.addInitScript(({ key, value }) => {
        if (!sessionStorage.getItem("consent-seeded")) {
          sessionStorage.setItem("consent-seeded", "1");
          localStorage.setItem(key, value);
        }
      }, { key: CONSENT_KEY, value: consent });
    if (cookies) await page.context().addCookies(cookies.map((name) => ({ name, value: "1", url: BASE_URL })));
    await run(page, { pixelRequests, state });
  });

// Waits until the pixel config has settled and React had a chance to render the result.
const visit = async (page, path) => {
  await page.goto(BASE_URL + path);
  await page.evaluate(async () => {
    await (await import("/src/lib/ad-pixel-config.ts")).getAdPixelConfig();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
};

const banner = (page) => page.locator(".consent-banner");
const accept = (page) => banner(page).getByRole("button", { name: "Accept" });
const reject = (page) => banner(page).getByRole("button", { name: "Reject" });
const footerSettings = (page) => page.locator("footer").getByRole("button", { name: "Cookie settings" });
const storedConsent = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), CONSENT_KEY);
const dataLayer = (page) => page.evaluate(() => (window.dataLayer ?? []).map((args) => Array.from(args)));
const pageViews = async (page) =>
  (await dataLayer(page)).filter(([kind, name]) => kind === "event" && name === "page_view");
const bothScripts = (requests) =>
  requests.some((url) => url === "https://connect.facebook.net/en_US/fbevents.js") &&
  requests.some((url) => url === `https://www.googletagmanager.com/gtag/js?id=${GOOGLE_ID}`);

// Survives the full reload that leaves the public pages.
const onFreshDashboard = (page) => waitFor(async () => {
  try {
    return await page.evaluate(() => location.pathname === "/dashboard" &&
      document.readyState === "complete" && !window.sameDocument);
  } catch {
    return false;
  }
}, { label: "a fresh /dashboard document" });

const dormant = (results) => fixture({ config: BASE_CONFIG }, async (page, { pixelRequests, state }) => {
  await visit(page, "/");
  results.check("dormant: no banner, no footer Cookie settings, no pixel request",
    (await banner(page).count()) === 0 && (await footerSettings(page).count()) === 0 &&
    pixelRequests.length === 0, pixelRequests.join(", "));
  results.check("dormant: the public config is fetched once",
    state.requests.filter((line) => line === "GET /public-config").length === 1,
    state.requests.join(", "));
});

const undecided = (results) => fixture({}, async (page, { pixelRequests }) => {
  await visit(page, "/");
  await banner(page).waitFor();
  const boxes = [await accept(page).boundingBox(), await reject(page).boundingBox()];
  const styles = await banner(page).locator("button").evaluateAll((buttons) => buttons.map((button) => {
    const style = getComputedStyle(button);
    return [style.fontWeight, style.fontSize, style.color, style.backgroundColor, style.borderColor].join();
  }));
  results.check("undecided: Accept and Reject have the same size and styling",
    boxes.every(Boolean) && Math.abs(boxes[0].width - boxes[1].width) < 0.5 &&
    Math.abs(boxes[0].height - boxes[1].height) < 0.5 && boxes[0].height >= 44 &&
    styles.length === 2 && styles[0] === styles[1], JSON.stringify({ boxes, styles }));
  const dialog = page.getByRole("dialog", { name: "Advertising cookies" });
  results.check("undecided: a labelled non-modal dialog links both policies",
    (await dialog.getAttribute("aria-modal")) === "false" &&
    (await dialog.locator('a[href="/privacy"]').count()) === 1 &&
    (await dialog.locator('a[href="/cookie-policy"]').count()) === 1);
  results.check("undecided: first visit does not move focus into the banner",
    await page.evaluate(() => !document.activeElement?.closest(".consent-banner")));
  results.check("undecided: no pixel request", pixelRequests.length === 0, pixelRequests.join(", "));
});

const scrollPadding = (page) => page.evaluate(() => document.documentElement.style.scrollPaddingBottom);

const privatePagesUndecided = (results) => fixture({}, async (page, { pixelRequests }) => {
  for (const path of ["/dashboard", "/login"]) {
    await visit(page, path);
    results.check("undecided on " + path + ": no banner", (await banner(page).count()) === 0);
  }
  await visit(page, "/");
  await banner(page).waitFor();
  const reserved = await scrollPadding(page);
  results.check("visible banner reserves its height as scroll padding (WCAG 2.4.11)",
    /^\d+px$/.test(reserved) && parseInt(reserved, 10) >= 44, reserved);
  await page.evaluate(() => {
    history.pushState({}, "", "/dashboard");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await banner(page).waitFor({ state: "detached" });
  results.check("navigating from the landing to /dashboard hides the banner and frees the scroll padding",
    (await scrollPadding(page)) === "" && pixelRequests.length === 0, await scrollPadding(page));
});

const cookiePolicyButton = (results) => fixture({ consent: accepted(false) }, async (page) => {
  await visit(page, "/cookie-policy");
  const button = page.getByRole("button", { name: "Open cookie settings" });
  await button.click();
  await page.waitForFunction(() => document.activeElement?.classList.contains("consent-banner"));
  const pressed = await banner(page).getByRole("button", { pressed: true }).textContent();
  results.check("cookie policy page re-opens the banner showing the current choice", pressed === "Reject", pressed);
});

const dormantCookiePolicy = (results) => fixture({ config: BASE_CONFIG }, async (page) => {
  await visit(page, "/cookie-policy");
  results.check("dormant: the cookie policy shows no Cookie settings button",
    (await page.getByRole("button", { name: "Open cookie settings" }).count()) === 0);
});

const rejected = (results) => fixture({}, async (page, { pixelRequests }) => {
  await visit(page, "/");
  await reject(page).click();
  const record = await storedConsent(page);
  await page.reload();
  await visit(page, "/");
  results.check("reject: stores ads false, banner stays closed after reload, no pixel request",
    record?.ads === false && record.version === 1 && (await banner(page).count()) === 0 &&
    pixelRequests.length === 0, JSON.stringify(record) + " " + pixelRequests.join(", "));
});

const acceptedOnPublicPage = (results) => fixture({}, async (page, { pixelRequests }) => {
  await visit(page, "/?utm_source=ad#pricing");
  await accept(page).click();
  await waitFor(() => bothScripts(pixelRequests), { label: "both pixel scripts" });
  await page.waitForFunction(() => window.metaStub && window.googleStubLoaded);
  const meta = await page.evaluate(() => window.metaStub);
  const tracks = meta.calls.filter(([method]) => method === "track");
  results.check("accept: Meta gets autoConfig false, disablePushState, init without user data",
    meta.disablePushState === true &&
    JSON.stringify(meta.calls.slice(0, 2)) === JSON.stringify([["set", "autoConfig", false, META_ID], ["init", META_ID]]),
    JSON.stringify(meta));
  results.check("accept: exactly one manual Meta PageView", JSON.stringify(tracks) === JSON.stringify([["track", "PageView"]]),
    JSON.stringify(tracks));
  const layer = await dataLayer(page);
  const config = layer.find(([kind]) => kind === "config");
  const views = await pageViews(page);
  results.check("accept: Google consent granted and config sends no automatic page view",
    layer.some(([kind, mode, value]) => kind === "consent" && mode === "update" && value.ad_storage === "granted") &&
    config?.[1] === GOOGLE_ID && config[2].send_page_view === false && config[2].allow_google_signals === false,
    JSON.stringify(layer));
  results.check("accept: one page_view with origin and path only",
    views.length === 1 && views[0][2].page_location === BASE_URL + "/" && views[0][2].page_path === "/",
    JSON.stringify(views));
  await page.locator('footer a[href="/terms"]').first().click();
  await page.waitForURL("**/terms");
  await waitFor(async () => (await pageViews(page)).length === 2, { label: "a second page_view" });
  const metaViews = await page.evaluate(() => window.metaStub.calls.filter(([, name]) => name === "PageView").length);
  results.check("accept: SPA navigation to a public page sends one view each and no new script",
    (await pageViews(page))[1][2].page_path === "/terms" && metaViews === 2 && pixelRequests.length === 2,
    pixelRequests.join(", "));
});

const loginAfterAccept = (results) => fixture({ consent: accepted(true) }, async (page, { pixelRequests }) => {
  await visit(page, "/?auth=login");
  await waitFor(() => bothScripts(pixelRequests), { label: "both pixel scripts" });
  await page.evaluate(() => { window.sameDocument = true; });
  const before = pixelRequests.length;
  const dialog = page.getByRole("dialog").filter({ has: page.locator("#email") });
  await dialog.locator("#email").fill("e2e@example.com");
  await dialog.locator("#password").fill("whatever-password");
  await dialog.locator("button[type=submit]").click();
  await onFreshDashboard(page);
  // Give a late script or page_view the chance to show up before asserting absence.
  await page.waitForTimeout(500);
  const views = await pageViews(page);
  results.check("login after accept: /dashboard opens with a full load and loads no pixel",
    pixelRequests.length === before && !pixelRequests.some((url) => url.includes("dashboard")) &&
    views.length === 0 && (await page.evaluate(() => !window.fbq && !window.gtag)),
    pixelRequests.join(", "));
});

const privatePages = (results) => fixture({ consent: accepted(true) }, async (page, { pixelRequests }) => {
  for (const path of ["/dashboard", "/r/private-token", "/reset-password?token=x", "/auth/google/done"]) {
    await visit(page, path);
    results.check(path + " with prior consent loads no pixel",
      pixelRequests.length === 0 && (await page.evaluate(() => !window.fbq && !window.gtag)),
      pixelRequests.join(", "));
  }
});

const withdrawal = (results) =>
  fixture({ consent: accepted(true), cookies: ["_fbp", "_ga", "_ga_TEST12345", "_gcl_au", "keep_me"] },
    async (page, { pixelRequests }) => {
      await visit(page, "/");
      await waitFor(() => bothScripts(pixelRequests), { label: "both pixel scripts" });
      const before = pixelRequests.length;
      await footerSettings(page).click();
      await banner(page).waitFor();
      const reloaded = page.waitForEvent("load");
      await reject(page).click();
      await reloaded;
      await visit(page, "/");
      const names = (await page.context().cookies()).map((cookie) => cookie.name);
      results.check("withdrawal: pixel cookies deleted, others kept",
        names.includes("keep_me") && !names.some((name) => /^(_fbp|_ga|_gcl_)/.test(name)), names.join(", "));
      results.check("withdrawal: reload stores ads false and loads no pixel",
        (await storedConsent(page))?.ads === false && pixelRequests.length === before &&
        (await page.evaluate(() => !window.fbq && !window.gtag)), pixelRequests.join(", "));
    });

const keyboard = (results) => fixture({ viewport: PHONE }, async (page, { pixelRequests }) => {
  await visit(page, "/");
  await banner(page).waitFor();
  const fits = await page.evaluate(() => {
    const inside = [...document.querySelectorAll(".consent-banner button")].map((button) => {
      const box = button.getBoundingClientRect();
      return box.left >= 0 && box.right <= window.innerWidth && box.width > 0;
    });
    return inside.length === 2 && inside.every(Boolean) &&
      document.documentElement.scrollWidth <= window.innerWidth;
  });
  results.check("375 px: both buttons visible without horizontal scroll", fits);
  const tabbed = [];
  for (let press = 0; press < 3 && tabbed.at(-1) !== "Accept"; press += 1) {
    await page.keyboard.press("Tab");
    tabbed.push(await page.evaluate(() => document.activeElement?.textContent?.trim()));
  }
  results.check("first visit: Accept is reached within 3 Tab presses",
    tabbed.at(-1) === "Accept", tabbed.join(" | "));
  await banner(page).locator('a[href="/cookie-policy"]').focus();
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => document.activeElement?.textContent);
  await page.keyboard.press("Tab");
  const second = await page.evaluate(() => document.activeElement?.textContent);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await waitFor(() => bothScripts(pixelRequests), { label: "pixels after keyboard Accept" });
  results.check("keyboard: Tab reaches Accept then Reject, Enter accepts",
    first === "Accept" && second === "Reject" && (await storedConsent(page))?.ads === true &&
    (await banner(page).count()) === 0, `${first} | ${second}`);
  await footerSettings(page).click();
  await page.waitForFunction(() => document.activeElement?.classList.contains("consent-banner"));
  await page.keyboard.press("Escape");
  results.check("reopened banner takes focus and Escape closes it without a change",
    (await banner(page).count()) === 0 && (await storedConsent(page))?.ads === true);
});

// Both choices must sit inside the viewport and inside the banner's visible (unscrolled) area.
const bothButtonsInView = (page) => page.evaluate(() => {
  const area = document.querySelector(".consent-banner").getBoundingClientRect();
  const boxes = [...document.querySelectorAll(".consent-banner button")].map((button) => button.getBoundingClientRect());
  return boxes.length === 2 && boxes.every((box) => box.width > 0 && box.height >= 44 &&
    box.left >= 0 && box.right <= window.innerWidth && box.top >= 0 && box.bottom <= window.innerHeight &&
    box.top >= area.top && box.bottom <= area.bottom) &&
    Math.abs(boxes[0].width - boxes[1].width) < 1 && Math.abs(boxes[0].height - boxes[1].height) < 1 &&
    document.documentElement.scrollWidth <= window.innerWidth;
});

const smallPhone = (viewport) => (results) => fixture({ viewport }, async (page) => {
  const label = `${viewport.width}x${viewport.height}`;
  await visit(page, "/");
  await banner(page).waitFor();
  results.check(label + ": Accept and Reject both inside the viewport and the banner, same size",
    await bothButtonsInView(page));
  await reject(page).click();
  const focused = await page.evaluate(() => document.activeElement?.tagName);
  results.check(label + ": a first-visit choice moves focus to the page start, not <body>",
    focused === "MAIN" || focused === "H1", String(focused));
});

const signUpConversion = (results) => fixture({
  config: { ...ACTIVE, googleTagId: "AW-TEST12345", googleAdsSignupLabel: "signup_1" },
  consent: accepted(true),
}, async (page) => {
  await visit(page, "/");
  await page.waitForFunction(() => window.metaStub && window.googleStubLoaded);
  await page.evaluate(async () => (await import("/src/lib/ad-pixels.ts")).trackSignUp());
  const conversions = (await dataLayer(page)).filter(([kind, name]) => kind === "event" && name === "conversion");
  const registrations = await page.evaluate(() =>
    window.metaStub.calls.filter(([, name]) => name === "CompleteRegistration"));
  results.check("trackSignUp sends one conversion with only send_to, and one CompleteRegistration",
    JSON.stringify(conversions) === JSON.stringify([["event", "conversion", { send_to: "AW-TEST12345/signup_1" }]]) &&
    JSON.stringify(registrations) === JSON.stringify([["track", "CompleteRegistration"]]),
    JSON.stringify({ conversions, registrations }));
});

const signUpWithoutLabel = (results) => fixture({ consent: accepted(true) }, async (page) => {
  await visit(page, "/");
  await page.waitForFunction(() => window.metaStub && window.googleStubLoaded);
  await page.evaluate(async () => (await import("/src/lib/ad-pixels.ts")).trackSignUp());
  const conversions = (await dataLayer(page)).filter(([, name]) => name === "conversion");
  results.check("trackSignUp without a signup label sends no conversion", conversions.length === 0,
    JSON.stringify(conversions));
});

export async function run() {
  const results = new Results("consent banner and ad pixels");
  for (const step of [dormant, dormantCookiePolicy, undecided, privatePagesUndecided, rejected,
    acceptedOnPublicPage, loginAfterAccept, privatePages, withdrawal, keyboard, cookiePolicyButton,
    smallPhone({ width: 320, height: 568 }), smallPhone({ width: 360, height: 640 }),
    signUpConversion, signUpWithoutLabel])
    await step(results);
  return results;
}
