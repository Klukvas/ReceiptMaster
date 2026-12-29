// A tab left open across a deploy asks for a lazy-route file that no longer
// exists. The app must reload once and carry on, and must never go blank: a file
// that stays missing, or any other render failure, ends on a friendly fallback
// instead of a reload loop.
//
// /terms is lazy and public, so no API mock is needed. The guard's wording and
// timing checks import the TypeScript module through the Vite dev server.

import { BASE_URL, withPage } from "./support/harness.mjs";
import { Results } from "./support/runner.mjs";

const VIEWPORT = { viewport: { width: 1280, height: 900 } };
const LAZY_ROUTE = `${BASE_URL}/terms`;
const LAZY_CHUNK = /\/(src\/pages\/)?TermsPage[^/]*\.(tsx|js)(\?.*)?$/;
const TERMS_HEADING = /terms/i;

/** Counts full page loads: a reload is one more navigation request for the document. */
const countDocumentLoads = (page) => {
  const loads = { count: 0 };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      loads.count += 1;
    }
  });
  return loads;
};

const fallbackIn = (page) => page.getByRole("alert");

/** A page in a fresh tab; the language is pinned so the copy checks are stable. */
const withTab = (run) =>
  withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(8000);
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "en"));
    return run(page);
  });

// What asking for a removed chunk can look like, depending on the proxy in front.
const STALE_CHUNK_RESPONSES = [
  { name: "a 404", respond: (route) => route.fulfill({ status: 404 }) },
  {
    name: "the SPA's index.html",
    respond: (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><html></html>",
      }),
  },
  { name: "a dropped connection", respond: (route) => route.abort() },
];

const staleChunkReloadsOnce = async (results, { name, respond }) => {
  await withTab(async (page) => {
    const loads = countDocumentLoads(page);
    let chunkRequests = 0;
    await page.route(LAZY_CHUNK, (route) => {
      chunkRequests += 1;
      return chunkRequests === 1 ? respond(route) : route.continue();
    });

    await page.goto(LAZY_ROUTE);
    await page.getByRole("heading", { name: TERMS_HEADING }).first().waitFor();
    results.check(
      `a stale chunk answered with ${name} reloads once and the route renders`,
      loads.count === 2 &&
        chunkRequests === 2 &&
        (await fallbackIn(page).count()) === 0,
      `document loads: ${loads.count}, chunk requests: ${chunkRequests}`,
    );
  });
};

const missingChunkEndsOnFallback = async (results) => {
  await withTab(async (page) => {
    const loads = countDocumentLoads(page);
    let isChunkGone = true;
    await page.route("**/src/lib/sentry.ts*", (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `
          export async function initSentry() {}
          export function captureFrontendError() {
            sessionStorage.captureAttempts = Number(sessionStorage.captureAttempts || 0) + 1;
            throw new Error("reporting failed");
          }
        `,
      }),
    );
    await page.route(LAZY_CHUNK, (route) =>
      isChunkGone ? route.abort() : route.continue(),
    );

    await page.goto(LAZY_ROUTE);
    const fallback = fallbackIn(page);
    await fallback.waitFor();
    // A loop would keep navigating; give it the time to show itself.
    await page.waitForTimeout(1500);
    results.check(
      "a chunk that stays missing stops after one reload",
      loads.count === 2,
      `document loads: ${loads.count}`,
    );
    const text = await fallback.innerText();
    results.check(
      "only the failed retry attempts reporting and a throwing reporter leaves the fallback intact",
      (await page.evaluate(() => sessionStorage.captureAttempts)) === "1",
    );
    results.check(
      "the fallback is friendly and leaks no error detail",
      text.includes("Something went wrong") &&
        !/dynamically imported|TypeError|\.tsx|\.js/i.test(text),
      JSON.stringify(text),
    );

    isChunkGone = false;
    await fallback.getByRole("button", { name: "Reload page" }).click();
    await page.getByRole("heading", { name: TERMS_HEADING }).first().waitFor();
    results.check(
      "the fallback's button reloads into the working route",
      (await fallbackIn(page).count()) === 0,
    );
  });
};

const renderCrashDoesNotReload = async (results) => {
  await withTab(async (page) => {
    const loads = countDocumentLoads(page);
    await page.route(LAZY_CHUNK, (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: 'export const TermsPage = () => { throw new Error("render failed"); };',
      }),
    );

    await page.goto(LAZY_ROUTE);
    const fallback = fallbackIn(page);
    await fallback.waitFor();
    await page.waitForTimeout(500);
    results.check(
      "a render crash shows the fallback without reloading",
      loads.count === 1 && !(await fallback.innerText()).includes("render failed"),
      `document loads: ${loads.count}`,
    );
  });
};

const blockedStorageNeverLoops = async (results) => {
  await withTab(async (page) => {
    const loads = countDocumentLoads(page);
    // Only sessionStorage: the app itself needs localStorage to boot.
    await page.addInitScript(() => {
      const { getItem } = Storage.prototype;
      Storage.prototype.getItem = function guardedGetItem(key) {
        if (this === window.sessionStorage) {
          throw new DOMException("denied", "SecurityError");
        }
        return getItem.call(this, key);
      };
    });
    await page.route(LAZY_CHUNK, (route) => route.abort());

    await page.goto(LAZY_ROUTE);
    await fallbackIn(page).waitFor();
    await page.waitForTimeout(500);
    results.check(
      "without storage for the guard it falls back instead of risking a loop",
      loads.count === 1,
      `document loads: ${loads.count}`,
    );
  });
};

const guardAndWording = async (results) => {
  await withPage(VIEWPORT, async (page) => {
    await page.goto(`${BASE_URL}/`);
    const outcome = await page.evaluate(async () => {
      const { CHUNK_RELOAD_GUARD_MS, claimChunkReload, isChunkLoadError } =
        await import("/src/lib/chunk-load.ts");
      sessionStorage.clear();
      const start = 1_000_000;
      return {
        recognised: [
          "Failed to fetch dynamically imported module: https://x.test/assets/a.js",
          "error loading dynamically imported module: https://x.test/assets/a.js",
          "Importing a module script failed.",
          "'text/html' is not a valid JavaScript MIME type.",
          "Unable to preload CSS for /assets/a.css",
        ].map((message) => isChunkLoadError(new TypeError(message))),
        unrelated: [
          isChunkLoadError(new Error("Cannot read properties of undefined")),
          isChunkLoadError("Failed to fetch dynamically imported module"),
          isChunkLoadError(null),
        ],
        first: claimChunkReload(start),
        withinWindow: claimChunkReload(start + CHUNK_RELOAD_GUARD_MS - 1),
        afterWindow: claimChunkReload(start + CHUNK_RELOAD_GUARD_MS),
      };
    });
    results.check(
      "every browser's chunk-failure wording is recognised",
      outcome.recognised.every(Boolean),
      JSON.stringify(outcome.recognised),
    );
    results.check(
      "other errors are not chunk failures",
      outcome.unrelated.every((isChunkError) => !isChunkError),
      JSON.stringify(outcome.unrelated),
    );
    results.check(
      "one reload per window, and a later deploy gets a new one",
      outcome.first && !outcome.withinWindow && outcome.afterWindow,
      JSON.stringify(outcome),
    );
  });
};

const SENTRY_CONFIG = {
  sentryDsn: "https://abc@o123.ingest.de.sentry.io/1",
  release: "a".repeat(40),
  cfBeaconToken: null,
  attributionEnabled: false,
};
const INGEST = new URL(SENTRY_CONFIG.sentryDsn).origin;

// Use a blank same-origin document so app boot cannot initialize the module first.
const withReportingTab = (run) =>
  withTab(async (page) => {
    const url = `${BASE_URL}/reporting-fixture`;
    await page.route(`${INGEST}/**`, (route) => route.abort());
    await page.route(url, (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
    );
    await page.goto(url);
    await run(page);
  });

const manualCapture = async (results) => {
  await withReportingTab(async (page) => {
    await page.route(/\/@sentry(?:_react\.js|\/react\/)/, (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `
          window.calls = [];
          export function init(options) {
            window.calls.push("init");
            window.options = options;
            return {};
          }
          export function captureException(error) {
            window.calls.push(error.message);
            throw new Error("transport failed");
          }
        `,
      }),
    );
    const outcome = await page.evaluate(async (config) => {
      const { initSentry, captureFrontendError } = await import("/src/lib/sentry.ts");
      for (const sentryDsn of [null, "invalid", config.sentryDsn.replace("https:", "http:")]) {
        await initSentry({ ...config, sentryDsn });
      }
      const error = new Error("boundary");
      captureFrontendError(error);
      const dormant = !window.calls;
      await Promise.all([initSentry(config), initSentry(config)]);
      captureFrontendError(error);
      window.dispatchEvent(new ErrorEvent("error", { error }));
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("window") }));
      window.dispatchEvent(new PromiseRejectionEvent("unhandledrejection", {
        reason: new Error("rejection"),
        promise: Promise.resolve(),
      }));
      const { sendDefaultPii, defaultIntegrations, integrations, beforeSend } = window.options;
      return {
        dormant,
        calls: window.calls,
        tracingAbsent: !("tracesSampleRate" in window.options) &&
          !("tracesSampler" in window.options) &&
          !("enableTracing" in window.options) &&
          !("tracePropagationTargets" in window.options),
        manual: sendDefaultPii === false && defaultIntegrations === false &&
          Array.isArray(integrations) && integrations.length === 0 && typeof beforeSend === "function",
      };
    }, SENTRY_CONFIG);
    results.check("invalid settings and pre-init errors stay dormant", outcome.dormant);
    results.check("Sentry omits tracing options", outcome.tracingAbsent);
    results.check(
      "manual reporting starts once and contains SDK failures without duplicate captures",
      outcome.manual &&
        JSON.stringify(outcome.calls) === JSON.stringify(["init", "boundary", "window", "rejection"]),
      JSON.stringify(outcome),
    );
  });
};

const floodGuard = async (results) => {
  const mockSdk = (page) =>
    page.route(/\/@sentry(?:_react\.js|\/react\/)/, (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: `
          window.captures = 0;
          export function init() { return {}; }
          export function captureException() {
            window.captures++;
            throw new Error("transport failed");
          }
        `,
      }),
    );

  await withReportingTab(async (page) => {
    await mockSdk(page);
    const calls = await page.evaluate(async (config) => {
      const { initSentry, captureFrontendError } = await import("/src/lib/sentry.ts");
      await initSentry(config);
      for (let i = 0; i < 1000; i++) captureFrontendError(new Error("boom"));
      return window.captures;
    }, SENTRY_CONFIG);
    results.check("a loop of fresh errors reaches the SDK once", calls === 1);
  });

  const flood = (page) => page.evaluate(async (config) => {
    const { initSentry } = await import("/src/lib/sentry.ts");
    await initSentry(config);
    const warnings = [];
    const original = console.warn;
    console.warn = (...args) => warnings.push(args);
    try {
      for (let i = 1; i <= 25; i++) {
        const error = new Error("customer@example.test");
        error.stack = `    at fn (https://example.test/assets/index.js:1:${i})`;
        window.dispatchEvent(i % 2
          ? new ErrorEvent("error", { error })
          : new PromiseRejectionEvent("unhandledrejection", {
              reason: error,
              promise: Promise.resolve(),
            }));
      }
      return {
        calls: window.captures,
        count: sessionStorage.getItem("sentry-sent-count"),
        warnings,
      };
    } finally {
      console.warn = original;
    }
  }, SENTRY_CONFIG);

  await withReportingTab(async (page) => {
    await mockSdk(page);
    const first = await flood(page);
    const paused = (outcome) => outcome.count === "20" &&
      JSON.stringify(outcome.warnings) === '[["Error reporting paused for this tab"]]';
    results.check("both window listeners share 20 captures and one warning",
      first.calls === 20 && paused(first), JSON.stringify(first));
    await page.reload();
    const reload = await flood(page);
    results.check("the tab stays capped after reload",
      reload.calls === 0 && paused(reload), JSON.stringify(reload));

    const fresh = await page.context().newPage();
    try {
      await fresh.route(`${INGEST}/**`, (route) => route.abort());
      await fresh.route(page.url(), (route) =>
        route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
      );
      await mockSdk(fresh);
      await fresh.goto(page.url());
      const next = await flood(fresh);
      results.check("a tab without an opener gets its own budget",
        next.calls === 20 && paused(next), JSON.stringify(next));
    } finally {
      await fresh.close();
    }
  });
};

const privateEventData = async (results) => {
  await withReportingTab(async (page) => {
    const markers = [
      "UA213223130000026007233566001",
      "1234567890",
      "Bearer secret-token",
      "secret-token",
      "customer@example.test",
      "?key=private",
      "#fragment",
      "AbCdEfGhIjKlMnOp",
      "abcdEFGHijklMNOPqrst",
      "abcdef012345abcdef01",
      "87654321",
    ];
    const send = async ({ config, markers, name }) => {
      const { initSentry, captureFrontendError, sanitizeEvent } =
        await import("/src/lib/sentry.ts");
      const raw = markers.join(" ");
      const sanitized = sanitizeEvent({
        message: raw,
        request: { url: raw, cookies: { session: raw }, headers: { authorization: raw }, data: raw },
        user: { email: raw },
        breadcrumbs: [{ message: raw }],
        extra: { raw },
        contexts: { custom: { raw } },
        tags: { url: raw },
        exception: {
          values: [{
            type: "TypeError",
            value: raw,
            stacktrace: {
              frames: [
                {
                  filename: "/r/customer@example.test/app.js?key=private#fragment",
                  function: "Orders.save",
                  lineno: 42,
                  colno: 999_999,
                  in_app: true,
                  vars: { raw },
                  abs_path: raw,
                  context_line: raw,
                },
                {
                  filename: "secret-token.js",
                  function: "AbCdEfGhIjKlMnOp",
                  lineno: 1234567890,
                  colno: 1_000_000,
                  in_app: false,
                },
                {
                  filename: "chunk-87654321.tsx",
                  function: "abcdEFGHijklMNOPqrst",
                  lineno: -1,
                  colno: 1.5,
                  in_app: raw,
                },
                { filename: "abcdef012345abcdef01.js", function: raw },
                { filename: "AbCdEfGhIjKlMnOp.js", function: raw },
                { filename: "index-A1b2_C-d.mjs", function: raw },
              ],
            },
          }, { type: name, value: raw }],
        },
      });
      await initSentry(config);
      const error = Object.assign(new Error(raw), {
        name,
        details: { raw },
        authorization: "Bearer secret-token",
      });
      error.stack = [
        `${error.name}: ${raw}`,
        "    at AbCdEfGhIjKlMnOp (https://example.test/AbCdEfGhIjKlMnOp.js:11:3)",
        "    at abcdEFGHijklMNOPqrst (https://example.test/secret-token-AbCdEfGhIjKlMnOp.js:1234567890:1234567890)",
        "    at UA213223130000026007233566001 (https://example.test/UA213223130000026007233566001.js:10:2)",
        "    at 1234567890 (https://example.test/1234567890.js:12:4)",
        "    at secret-token (https://example.test/secret-token.js:13:5)",
        "    at abcdef012345abcdef01 (https://example.test/abcdef012345abcdef01.js:14:6)",
        "    at Orders.save (https://example.test/customer@example.test/app.js?key=private#fragment:42:7)",
      ].join("\n");
      captureFrontendError(error);
      return JSON.stringify(sanitized);
    };
    const redacted = { filename: "<file>", function: "<fn>" };
    const names = [
      ["token", "AbCdEfGhIjKlMnOp"],
      ["all markers", markers.join(" ")],
    ];
    const positions = [[10, 2], [11, 3], [12, 4], [13, 5], [14, 6], [42, 7]];
    for (const [label, name] of names) {
      const [request, serialized] = await Promise.all([
        page.waitForRequest((request) =>
          request.method() === "POST" && new URL(request.url()).origin === INGEST,
        ),
        page.evaluate(send, { config: SENTRY_CONFIG, markers, name }),
      ]);
      const envelope = request.postData() ?? "";
      const [exception] = JSON.parse(envelope.split("\n")[2]).exception.values;
      const frames = exception.stacktrace.frames;
      const [first, second] = JSON.parse(serialized).exception.values;
      results.check(
        `only safe exception details, positions and boolean frame flags survive serialization (${label})`,
        markers.every((marker) => !serialized.includes(marker)) &&
          first.type === "TypeError" && second.type === "Error" &&
          first.value === "Unexpected frontend error" && second.value === first.value &&
          JSON.stringify(first.stacktrace.frames) ===
            JSON.stringify([
              { ...redacted, lineno: 42, colno: 999_999, in_app: true },
              { ...redacted, in_app: false },
              redacted,
              redacted,
              redacted,
              redacted,
            ]),
      );
      results.check(
        `the intercepted SDK envelope contains a generic error and no private markers (${label})`,
        exception.type === "Error" && exception.value === "Unexpected frontend error" &&
          frames.length === positions.length + 1 &&
          frames.every((frame) =>
            frame.filename === "<file>" && frame.function === "<fn>" &&
            (!("in_app" in frame) || typeof frame.in_app === "boolean"),
          ) &&
          frames.some((frame) =>
            !("lineno" in frame) && !("colno" in frame),
          ) &&
          positions.every(([line, column]) => frames.some((frame) =>
            frame.lineno === line && frame.colno === column,
          )) &&
          markers.every((marker) => !envelope.includes(marker)),
      );
    }
  });
};

export const run = async () => {
  const results = new Results("chunk recovery");
  for (const response of STALE_CHUNK_RESPONSES) {
    await staleChunkReloadsOnce(results, response);
  }
  await missingChunkEndsOnFallback(results);
  await renderCrashDoesNotReload(results);
  await blockedStorageNeverLoops(results);
  await guardAndWording(results);
  await manualCapture(results);
  await floodGuard(results);
  await privateEventData(results);
  return results;
};
