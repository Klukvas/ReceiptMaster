import { isDeepStrictEqual } from "node:util";
import { BASE_URL, createState, installApiMocks, withPage } from "./support/harness.mjs";
import { USER } from "./support/fixtures.mjs";
import { Results, settle, waitFor } from "./support/runner.mjs";

const key = "rm.attribution.v1";
const script = "https://static.cloudflareinsights.com/beacon.min.js";
const beaconResponse = {
  contentType: "application/javascript",
  body: "(window.beaconVisits ??= []).push(location.pathname);",
};
const config = {
  sentryDsn: null, release: null, cfBeaconToken: "test-token", attributionEnabled: true,
};

const holdConfig = () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  return {
    release,
    respond: async (route, json) => {
      await gate;
      await json(route, config);
    },
  };
};

// Let the boot promise and the subsequent idle callback run before checking absence.
const afterBoot = (page) => page.evaluate(async () => {
  const resolved = await (await import("/src/lib/public-config.ts")).getPublicConfig();
  await new Promise((resolve) => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => resolve(), { timeout: 2000 });
    else setTimeout(resolve, 0);
  });
  return resolved;
});

const visit = async (page, path, options) => {
  await page.goto(BASE_URL + path, options);
  return afterBoot(page);
};

const fixture = (options, run) =>
  withPage({ viewport: { width: 1280, height: 900 } }, async (page) => {
    page.setDefaultTimeout(10000);
    const state = createState();
    const bodies = [];
    state.handlers.push(async (route, request, json) => {
      if (request.path === "/public-config") {
        if (options.respond) await options.respond(route, json);
        else await json(route, options.config ?? config);
      } else if (request.path === "/auth/register" && request.method === "POST") {
        bodies.push(JSON.parse(request.body));
        if (options.success) {
          state.beforeSuccess = await page.evaluate(() => ({
            calls: window.attributionCalls,
            configPending: window.configPending,
          }));
          await json(route, { user: USER, access_token: "account", refresh_token: "refresh" }, 201);
        } else
          await json(route, { errorCode: "USER_ALREADY_EXISTS", error: "Already registered" }, 409);
      } else return false;
      return true;
    });
    await installApiMocks(page, state, { signedIn: false });
    await page.route(script, (route) => route.fulfill(beaconResponse));
    await page.addInitScript(({ key, blocked, seed, success }) => {
      if (seed && !sessionStorage.getItem("attribution-seeded")) {
        sessionStorage.setItem("attribution-seeded", "1");
        localStorage.setItem(key, seed);
      }
      // Successful signup loads a new dashboard document. Preserve the spy across it.
      window.attributionCalls = JSON.parse(sessionStorage.getItem("attribution-calls") ?? "[]");
      for (const method of ["getItem", "setItem", "removeItem"]) {
        const original = Storage.prototype[method];
        Storage.prototype[method] = function (...args) {
          if (args[0] === key) {
            window.attributionCalls.push(method);
            if (success) sessionStorage.setItem("attribution-calls", JSON.stringify(window.attributionCalls));
            if (blocked) throw new DOMException("Storage blocked", "SecurityError");
          }
          return original.apply(this, args);
        };
      }
    }, { key, blocked: options.blocked, seed: options.seed, success: options.success });
    const register = async (afterSubmit) => {
      const dialog = page.getByRole("dialog");
      await dialog.locator("#email").fill("owner@example.com");
      await dialog.locator("#password").fill("Secure-Pass-1234");
      await dialog.locator("#confirmPassword").fill("Secure-Pass-1234");
      const response = page.waitForResponse("**/api/v1/auth/register");
      await dialog.locator('button[type="submit"]').click();
      afterSubmit?.();
      await response;
      if (options.success) {
        await page.waitForURL("**/dashboard");
        await page.waitForLoadState("load");
      }
      return bodies[0];
    };
    await run(page, register, state);
  });

const readPage = async (page, read) => {
  try {
    return await read();
  } catch (error) {
    if (!error.message.includes("Execution context was destroyed")) throw error;
    await page.waitForLoadState("load");
    return read();
  }
};

const stored = (page) =>
  readPage(page, () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key));
const attributionCalls = (page) => readPage(page, () => page.evaluate(() => window.attributionCalls));
const untouched = async (page) => (await attributionCalls(page)).length === 0;
const removedOnlyAfterSuccess = async (page, state) =>
  state.beforeSuccess.calls.length === 0 &&
  isDeepStrictEqual(await attributionCalls(page), ["removeItem"]) &&
  (await stored(page)) === null;
const beaconCount = (page) => readPage(page, () => page.locator("script[data-cf-beacon]").count());

export async function run(results = new Results("signup attribution and public analytics")) {
  await fixture({ success: true }, async (page, register) => {
    await visit(page, "/uk?utm_source=%20receipt%00master%0A&utm_medium=share_page" +
      "&utm_campaign=made_with&utm_content=%7Flink&utm_term=%20%20&ref=" + "x".repeat(150) + "#pricing",
      { referer: "https://example.org/private?ignore=yes" });
    const first = await stored(page);
    await visit(page, "/ru?auth=register&plan=start&utm_source=second");
    results.check("later campaign leaves the entire first touch intact", isDeepStrictEqual(first, await stored(page)));
    const body = await register();
    results.check("localized plan signup sends only sanitized first-touch fields",
      body.locale === "ru" && isDeepStrictEqual(body.attribution, {
        landingPath: "/uk", utmSource: "receiptmaster", utmMedium: "share_page",
        utmCampaign: "made_with", utmContent: "link", ref: "x".repeat(128),
        referrerOrigin: "https://example.org",
      }), JSON.stringify(body.attribution));
    results.check("successful registration clears storage", (await stored(page)) === null);
    results.check("dashboard reload has no beacon", (await beaconCount(page)) === 0);
  });

  await fixture({}, async (page, register) => {
    const source = "😀".repeat(65);
    await visit(page, "/?auth=register&utm_source=" + source + "&utm_content=x" + source);
    const { attribution } = await register();
    results.check("signup caps campaign fields at 128 UTF-16 units without splitting emoji",
      attribution?.utmSource === "😀".repeat(64) && attribution.utmContent === "x" + "😀".repeat(63),
      JSON.stringify(attribution));
  });

  await fixture({ seed: "broken JSON", config: { ...config, cfBeaconToken: null } }, async (page, register) => {
    await visit(page, "/", { referer: BASE_URL + "/r/private" });
    await page.locator(".landing-nav-auth button.landing-btn-dark").click();
    const body = await register();
    results.check("direct modal signup replaces corrupt storage and omits internal referrer",
      isDeepStrictEqual(body.attribution, { landingPath: "/" }) && body.locale === "en");
    results.check("failed signup keeps first touch", (await stored(page))?.landingPath === "/");
    results.check("unset token disables only the beacon", (await beaconCount(page)) === 0);
  });

  const expired = JSON.stringify({ at: Date.now() - 90 * 86400000, landingPath: "/ru" });
  await fixture({ seed: expired }, async (page, register) => {
    const path = "/tools/suma-propysom";
    await visit(page, path + "?utm_source=receiptmaster&utm_medium=pdf&utm_campaign=made_with");
    await page.locator('main a[href*="auth=register"]').first().click();
    const body = await register();
    results.check("tool CTA replaces expired visit with PDF campaign", isDeepStrictEqual(body.attribution, {
      landingPath: path, utmSource: "receiptmaster", utmMedium: "pdf", utmCampaign: "made_with",
    }));
  });

  await fixture({}, async (page, register) => {
    const path = "/uk/it-fop";
    await visit(page, path + "?utm_source=google&utm_medium=cpc&utm_campaign=it-fop");
    await page.locator('main a[href*="auth=register"]').first().click();
    const body = await register();
    results.check("IT-FOP landing CTA sends its first-touch campaign", isDeepStrictEqual(body.attribution, {
      landingPath: path, utmSource: "google", utmMedium: "cpc", utmCampaign: "it-fop",
    }));
  });

  await fixture({}, async (page, register) => {
    await visit(page, "/uk?auth=register");
    await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({
      at: Date.now(), landingPath: "/r/private?token=hidden", referrerOrigin: "bad url",
    })), key);
    const body = await register();
    results.check("invalid stored path cannot reach signup", body.locale === "uk" && !("attribution" in body));
  });

  for (const [label, options] of [
    ["disabled", { config: { ...config, attributionEnabled: false } }],
    ["blocked storage", { blocked: true }],
    ["non-200", { respond: (route, json) => json(route, config, 201) }],
    ["invalid config", { config: { ...config, release: 42 } }],
    ["network failure", { respond: (route) => route.abort() }],
    ["timeout", { respond: () => { /* Let the boot timeout abort the request. */ } }],
  ]) {
    await fixture({ ...options, success: true }, async (page, register, state) => {
      const resolved = await visit(page, "/?auth=register&utm_source=test");
      if (!options.blocked && label !== "disabled")
        results.check(label + " disables the whole config", isDeepStrictEqual(resolved, {
          sentryDsn: null, release: null, cfBeaconToken: null, attributionEnabled: false,
        }));
      results.check(label + " respects independent beacon gate",
        (await beaconCount(page)) === (options.blocked || label === "disabled" ? 1 : 0));
      const body = await register();
      results.check(label + " preserves signup without attribution", !("attribution" in body));
      if (!options.blocked) results.check(label + " only removes attribution after successful signup",
        await removedOnlyAfterSuccess(page, state));
    });
  }

  await fixture({}, async (page, _register, state) => {
    for (const path of ["/#pricing", "/uk", "/ru", "/uk/it-fop", "/tools", "/tools/suma-propysom",
      "/blog", "/blog/markup-vs-margin", "/blog/markup-vs-margin-uk",
      "/terms", "/privacy", "/refund-policy", "/cookie-policy"]) {
      const before = state.requests.filter((r) => r === "GET /public-config").length;
      await visit(page, path);
      await page.waitForFunction(() => window.beaconVisits?.length);
      const tags = await page.locator("script[data-cf-beacon]").evaluateAll((scripts) =>
        scripts.map((s) => [s.src, s.defer, JSON.parse(s.dataset.cfBeacon)]));
      results.check(path + " fetches config once and inserts one deferred non-SPA beacon",
        state.requests.filter((r) => r === "GET /public-config").length === before + 1 &&
        isDeepStrictEqual(await page.evaluate(() => window.beaconVisits), [path.split("#")[0]]) &&
        isDeepStrictEqual(tags, [[script, true, { token: config.cfBeaconToken, spa: false }]]));
    }
    for (const path of ["/r/private", "/share/private", "/reset-password", "/forgot-password",
      "/reset-password#token=private", "/auth/token", "/?access_token=private", "/#token=private",
      "/dashboard", "/orders", "/uk/r/private", "/uk/privacy", "/ru/tools", "/en/blog",
      "/uk/blog/markup-vs-margin", "/tools/does-not-exist", "/blog/does-not-exist", "/pricing"]) {
      await visit(page, path);
      results.check(path + " has neither beacon nor storage access",
        (await beaconCount(page)) === 0 && await untouched(page));
    }
  });

  await fixture({}, async (page) => {
    // Simulate takeover of an existing static root and head.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const root = document.getElementById("root");
        if (!root) return;
        observer.disconnect();
        root.textContent = "Static copy";
        document.querySelector("title").dataset.prerendered = "";
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await visit(page, "/privacy");
    await page.waitForFunction(() => window.beaconVisits?.length);
    await page.locator("main h1").waitFor();
    await page.locator('footer a[href="/terms"]').click();
    await page.waitForURL("**/terms");
    results.check("prerender takeover and SPA navigation keep one beacon", (await beaconCount(page)) === 1);
  });

  const firstTouch = { landingPath: "/uk", utmSource: "first" };
  await fixture({
    success: true,
    seed: JSON.stringify({ at: Date.now(), ...firstTouch }),
  }, async (page, register, state) => {
    await visit(page, "/dashboard");
    await page.locator('form a[href="/?auth=register"]').click();
    const body = await register();
    results.check("signup from the dashboard login sends the stored first touch",
      isDeepStrictEqual(body.attribution, firstTouch) &&
      isDeepStrictEqual(state.beforeSuccess.calls, ["getItem"]), JSON.stringify(body.attribution));
    results.check("dashboard signup removes the first touch once after success",
      isDeepStrictEqual(await attributionCalls(page), ["getItem", "removeItem"]) &&
      (await stored(page)) === null);
  });

  const delayed = holdConfig();
  await fixture({
    success: true,
    seed: JSON.stringify({ at: Date.now(), ...firstTouch }),
    respond: delayed.respond,
  }, async (page, register) => {
    await page.goto(BASE_URL + "/?auth=register&utm_source=second", { waitUntil: "domcontentloaded" });
    const dashboard = page.waitForResponse((response) =>
      response.url() === BASE_URL + "/dashboard" && response.request().isNavigationRequest());
    const body = await register(() => setTimeout(delayed.release, 300));
    results.check("signup waits for delayed config and sends the existing first touch",
      isDeepStrictEqual(body.attribution, firstTouch), JSON.stringify(body.attribution));
    const navigation = await dashboard;
    results.check("successful signup clears the record across a full dashboard navigation",
      navigation.status() === 200 && (await stored(page)) === null);
  });

  await fixture({
    success: true,
    seed: JSON.stringify({ at: Date.now(), ...firstTouch }),
    respond: () => { /* Leave the config request unanswered. */ },
  }, async (page, register, state) => {
    await page.goto(BASE_URL + "/?auth=register", { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const { getPublicConfig } = await import("/src/lib/public-config.ts");
      window.configPending = true;
      void getPublicConfig().then(() => { window.configPending = false; });
    });
    const body = await register();
    results.check("signup deadline omits the existing first touch while config is pending",
      state.beforeSuccess.configPending && !("attribution" in body));
    results.check("successful signup removes the first touch once while config is pending",
      await removedOnlyAfterSuccess(page, state));
  });

  const late = holdConfig();
  await fixture({ respond: late.respond }, async (page) => {
    await page.goto(BASE_URL + "/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => history.pushState(null, "", "/dashboard"));
    late.release();
    await page.waitForLoadState("load");
    const resolved = await afterBoot(page);
    results.check("late config cannot inject a beacon after SPA navigation to dashboard",
      resolved.cfBeaconToken === config.cfBeaconToken && (await beaconCount(page)) === 0);
  });

  for (const method of ["pushState", "replaceState"]) {
    await fixture({}, async (page, _register, state) => {
      // Hold the real script request after insertion, then change the URL without
      // unloading the document. A detached script can still execute and send data.
      let pending;
      await page.route(script, (route) => { pending = route; });
      await visit(page, "/");
      await waitFor(() => pending, { label: "pending Cloudflare script" });
      const removed = await page.evaluate((method) => {
        const tag = document.querySelector("script[data-cf-beacon]");
        history[method](history.state, "", "/dashboard");
        return tag && !tag.isConnected && !tag.hasAttribute("data-cf-beacon");
      }, method);
      await pending.fulfill({
        ...beaconResponse,
        body: beaconResponse.body + 'navigator.sendBeacon("/api/v1/test-beacon", location.pathname);',
      });
      const response = await pending.request().response();
      await response?.finished();
      const ran = await settle(() => page.evaluate(() => !!window.beaconVisits), { timeoutMs: 500 });
      results.check(method + " to dashboard cancels a pending beacon before execution",
        removed && page.url() === BASE_URL + "/dashboard" && !ran &&
        !state.requests.includes("POST /test-beacon") && (await beaconCount(page)) === 0);
    });
  }

  await fixture({}, async (page, _register, state) => {
    await visit(page, "/?utm_source=dormant");
    const { at, ...record } = (await stored(page)) ?? {};
    results.check("dormant pixels: first touch is captured at boot exactly as before",
      Number.isFinite(at) && isDeepStrictEqual(record, { landingPath: "/", utmSource: "dormant" }) &&
      (await attributionCalls(page)).includes("setItem") &&
      state.requests.filter((r) => r === "GET /public-config").length === 1 &&
      (await page.evaluate(() => localStorage.getItem("rm.consent.v1"))) === null);
  });

  // With a pixel id configured the banner is active and capture waits for the visitor.
  // Called directly: until public-config.ts accepts the pixel fields, it reports the
  // widened body as disabled and boot skips attribution; afterwards boot calls it too.
  const pixels = { ...config, cfBeaconToken: null, metaPixelId: "123456789012345", googleTagId: "G-TEST12345" };
  for (const choice of ["Accept", "Reject"]) {
    await fixture({ config: pixels }, async (page) => {
      for (const host of ["https://connect.facebook.net/**", "https://www.googletagmanager.com/**"])
        await page.route(host, (route) => route.fulfill({ contentType: "application/javascript", body: "" }));
      await visit(page, "/?utm_source=consent");
      await page.evaluate(async () => {
        const { startConsentedAttribution } = await import("/src/lib/attribution.ts");
        startConsentedAttribution(new URL(location.href), document.referrer);
        await (await import("/src/lib/ad-pixel-config.ts")).getAdPixelConfig();
      });
      const undecided = await stored(page);
      await page.locator(".consent-banner").getByRole("button", { name: choice }).click();
      const after = choice === "Accept"
        ? await waitFor(() => stored(page), { label: "consented first touch" }).then(() => stored(page))
        : await stored(page);
      results.check("active banner: undecided stores nothing, " + choice + (choice === "Accept"
        ? " stores the initial landing" : " never stores"),
      undecided === null && (choice === "Accept"
        ? after?.landingPath === "/" && after.utmSource === "consent"
        : after === null), JSON.stringify(after));
    });
  }
  return results;
}
