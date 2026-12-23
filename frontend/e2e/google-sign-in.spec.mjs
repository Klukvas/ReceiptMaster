// Google sign-in (dormant until public-config says otherwise): the button and its flag, the
// /auth/google/done page (fragment cleared before the one-time code is redeemed, redeemed once),
// the dead-end-free GOOGLE_ACCOUNT_EXISTS screen, and connecting Google from Profile.

import { BASE_URL, createState, installApiMocks, withPage } from "./support/harness.mjs";
import { USER } from "./support/fixtures.mjs";
import { Results, settle } from "./support/runner.mjs";

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const CODE = `${"Gc4_-".repeat(8)}abc`;
const SUPPORT = "receiptmaster-support@flux-lab.dev";
const CONSENT_URL = "https://accounts.google.com/o/oauth2/v2/auth?client_id=e2e";
const BUTTON = { name: "Continue with Google" };

const configHandler = (config) => (route, { path }, json) =>
  path === "/public-config" ? json(route, config).then(() => true) : false;

const profileHandler = (extra) => (route, { path, method }, json) =>
  path === "/auth/profile" && method === "GET"
    ? json(route, { ...USER, ...extra }).then(() => true)
    : false;

/** Page with the API mocked; `handlers` answer before the harness defaults. */
const open = async (page, { signedIn = false, handlers = [] } = {}) => {
  const state = { ...createState(), handlers };
  await installApiMocks(page, state, { signedIn });
  return state;
};

const flagsLoaded = (page) =>
  page.waitForResponse((response) => response.url().includes("/api/v1/public-config"));

const buttonCount = (scope) => scope.getByRole("button", BUTTON).count();

const dormantButton = async (results) => {
  for (const [label, config] of [
    ["config without the field", { sentryDsn: null, cfBeaconToken: null, release: null, attributionEnabled: false }],
    ["googleSignIn false", { googleSignIn: false, emailLive: true }],
    ["googleSignIn not a boolean", { googleSignIn: "true" }],
  ]) {
    await withPage(DESKTOP, async (page) => {
      page.setDefaultTimeout(6000);
      await open(page, { handlers: [configHandler(config)] });
      const loaded = flagsLoaded(page);
      await page.goto(`${BASE_URL}/?auth=login`);
      await page.getByRole("dialog").waitFor();
      await loaded;
      await settle(async () => false, { timeoutMs: 300 });
      results.check(`button: hidden with ${label}`, (await buttonCount(page)) === 0);
    });
  }
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    await open(page);
    await page.goto(`${BASE_URL}/?auth=register`);
    await page.getByRole("dialog").waitFor();
    await settle(async () => false, { timeoutMs: 500 });
    results.check("button: hidden when public-config fails (404)", (await buttonCount(page)) === 0);
  });
};

const liveButton = async (results) => {
  for (const [entry, locale] of [["/?auth=login", "en"], ["/?auth=register", "uk"], ["/dashboard", "en"]]) {
    await withPage(DESKTOP, async (page) => {
      page.setDefaultTimeout(6000);
      const starts = [];
      await open(page, {
        handlers: [
          configHandler({ googleSignIn: true, emailLive: false }),
          async (route, { path, search }) => {
            if (path !== "/auth/google/start") return false;
            starts.push(search);
            await route.fulfill({ status: 200, contentType: "text/html", body: "<p>google</p>" });
            return true;
          },
        ],
      });
      if (locale !== "en") await page.addInitScript((lng) => localStorage.setItem("i18nextLng", lng), locale);
      await page.goto(`${BASE_URL}${entry}`);
      const button = page.getByTestId("google-sign-in").getByRole("button");
      await button.waitFor();
      const height = await button.evaluate((element) => element.getBoundingClientRect().height);
      results.check(`button ${entry}: visible, at least 44px tall`, height >= 44, String(height));
      await button.click();
      await page.waitForURL("**/api/v1/auth/google/start**");
      results.check(
        `button ${entry}: full navigation to /auth/google/start with locale=${locale}`,
        starts.length === 1 && starts[0] === `?locale=${locale}`,
        JSON.stringify(starts),
      );
    });
  }
};

/** /auth/google/done with the exchange answered by `answer` once `release()` is called. */
const openDone = async (page, hash, answer, { emailLive = false } = {}) => {
  const seen = { exchanges: [] };
  let release;
  const released = new Promise((resolve) => (release = resolve));
  await open(page, {
    handlers: [
      configHandler({ googleSignIn: true, emailLive }),
      async (route, { path, body }, json) => {
        if (path !== "/auth/google/exchange") return false;
        seen.exchanges.push(JSON.parse(body || "{}"));
        await released;
        await answer(route, json);
        return true;
      },
    ],
  });
  await page.goto(`${BASE_URL}/auth/google/done${hash}`);
  return { seen, release };
};

const doneHappyPath = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(8000);
    const { seen, release } = await openDone(page, `#code=${CODE}`, (route, json) =>
      json(route, { access_token: "google-access", refresh_token: "google-refresh", user: USER }),
    );
    await page.getByRole("status").filter({ hasText: "Signing you in" }).waitFor();
    await settle(async () => seen.exchanges.length > 0);
    results.check(
      "done: the code is gone from the address bar before the exchange resolves",
      !page.url().includes("#") && !page.url().includes(CODE),
      page.url(),
    );
    release();
    await page.waitForURL("**/dashboard");
    results.check(
      "done: exchange sent once with { code, locale }",
      JSON.stringify(seen.exchanges) === JSON.stringify([{ code: CODE, locale: "en" }]),
      JSON.stringify(seen.exchanges),
    );
    results.check(
      "done: the session is stored and the app opens on the dashboard",
      (await page.evaluate(() => localStorage.getItem("auth_token"))) === "google-access",
    );
  });
};

const doneErrors = async (results) => {
  const fragments = [
    ["#error=access_denied", "Google sign-in was cancelled."],
    ["#error=invalid_state", "This sign-in link has expired or was opened in another browser"],
    ["#error=google_failed", "Google sign-in failed. Try again in a moment."],
    ["", "This sign-in link is incomplete"],
    ["#code=not%20a%20code", "This sign-in link is incomplete"],
  ];
  for (const [hash, text] of fragments) {
    await withPage(DESKTOP, async (page) => {
      page.setDefaultTimeout(6000);
      const { seen } = await openDone(page, hash, () => undefined);
      const alert = page.getByRole("alert").filter({ hasText: text });
      await alert.waitFor();
      results.check(
        `done "${hash}": explained, no exchange, fragment cleared, way back offered`,
        seen.exchanges.length === 0 &&
          !page.url().includes("#") &&
          (await page.getByRole("link", { name: "Back to sign in" }).count()) === 1,
        page.url(),
      );
    });
  }
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const { release } = await openDone(page, `#code=${CODE}`, (route, json) =>
      json(route, { error: "Google sign-in failed or has expired. Try again.", errorCode: "GOOGLE_SIGN_IN_FAILED" }, 400),
    );
    release();
    await page.getByRole("alert").filter({ hasText: "Google sign-in failed or has expired" }).waitFor();
    results.check(
      "done: GOOGLE_SIGN_IN_FAILED is shown, nothing stored",
      (await page.evaluate(() => localStorage.getItem("auth_token"))) === null,
    );
  });
};

const EXISTING_EMAIL = "owner@example.com";

const accountExists = async (results) => {
  // The 409 body carries the verified Google address at the top level (ApiError details).
  for (const emailLive of [true, false]) {
    const email = emailLive ? EXISTING_EMAIL : undefined;
    await withPage(DESKTOP, async (page) => {
      page.setDefaultTimeout(6000);
      const { release } = await openDone(
        page,
        `#code=${CODE}`,
        (route, json) =>
          json(route, { error: "exists", errorCode: "GOOGLE_ACCOUNT_EXISTS", ...(email && { email }) }, 409),
        { emailLive },
      );
      release();
      const screen = page.getByTestId("google-account-exists");
      await screen.getByRole("alert").waitFor();
      await settle(async () => (await screen.locator("p").count()) >= 2);
      const forgot = await screen.getByRole("link", { name: "Forgot password?" }).count();
      const support = await screen.getByRole("link", { name: SUPPORT }).count();
      results.check(
        `409 (emailLive ${emailLive}): ${emailLive ? "forgot-password link" : "support address"} only`,
        emailLive ? forgot === 1 && support === 0 : forgot === 0 && support === 1,
        JSON.stringify({ forgot, support }),
      );
      await screen.getByRole("link", { name: "Sign in with password" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      results.check(
        "409: 'Sign in with password' opens the sign-in form",
        (await dialog.locator("#password").count()) === 1,
      );
      const emailInput = dialog.locator("#email");
      await settle(async () => (await emailInput.inputValue()) === (email ?? ""));
      const prefilled = await emailInput.inputValue();
      results.check(
        email ? "409: the sign-in form is prefilled with the email" : "409 without an email: the email field starts empty",
        prefilled === (email ?? ""),
        JSON.stringify({ prefilled }),
      );
      if (!email) return;
      const url = decodeURIComponent(page.url());
      const history = await page.evaluate(() => JSON.stringify(window.history.state ?? null));
      results.check(
        "409: the email never enters the URL or history state",
        !url.includes(EXISTING_EMAIL) && !history.includes(EXISTING_EMAIL),
        JSON.stringify({ url }),
      );
    });
  }
};

const openProfile = async (page, methods, extraHandlers = []) => {
  const state = await open(page, {
    signedIn: true,
    handlers: [configHandler({ googleSignIn: true, emailLive: false }), profileHandler(methods), ...extraHandlers],
  });
  await page.goto(`${BASE_URL}/profile`);
  await page.getByRole("heading", { level: 1 }).waitFor();
  return state;
};

const profileConnect = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const links = [];
    let answer = "wrong";
    await page.route("https://accounts.google.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<p>consent</p>" }),
    );
    await openProfile(page, { googleLinked: false, hasPassword: true }, [
      async (route, { path, body }, json) => {
        if (path !== "/auth/google/link") return false;
        links.push(JSON.parse(body || "{}"));
        await (answer === "wrong"
          ? json(route, { error: "Validation error for currentPassword: Current password is incorrect", errorCode: "VALIDATION_ERROR" }, 400)
          : json(route, { url: CONSENT_URL }));
        return true;
      },
    ]);
    await page.getByRole("button", { name: "Connect Google" }).click();
    await page.getByRole("button", { name: "Continue to Google" }).click();
    results.check(
      "profile: an empty password is refused before any request",
      links.length === 0 && (await page.locator("#googleLinkPassword-error").count()) === 1,
    );
    await page.locator("#googleLinkPassword").fill("wrong-password");
    await page.getByRole("button", { name: "Continue to Google" }).click();
    await page.locator("#googleLinkPassword-error").filter({ hasText: "The current password is incorrect" }).waitFor();
    results.check("profile: a wrong password is explained under the field", true);
    answer = "ok";
    await page.locator("#googleLinkPassword").fill("right-password");
    await page.getByRole("button", { name: "Continue to Google" }).click();
    await page.waitForURL("https://accounts.google.com/**");
    results.check(
      "profile: Connect Google posts the password and follows the returned URL",
      JSON.stringify(links.at(-1)) === JSON.stringify({ currentPassword: "right-password" }) &&
        page.url() === CONSENT_URL,
      JSON.stringify(links),
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    await openProfile(page, { googleLinked: true, hasPassword: true });
    await page.getByText("Google account connected").waitFor();
    results.check(
      "profile: a linked account shows the status and no connect button",
      (await page.getByRole("button", { name: "Connect Google" }).count()) === 0,
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    await openProfile(page, { googleLinked: true, hasPassword: false });
    const note = page.getByRole("status").filter({ hasText: "first set a password" });
    await note.getByRole("link", { name: SUPPORT }).waitFor();
    results.check(
      "profile: without a password, Change Password and Edit Profile are replaced by the note",
      (await page.getByRole("button", { name: "Change Password" }).count()) === 0 &&
        (await page.getByRole("button", { name: "Edit Profile" }).count()) === 0 &&
        (await note.getByRole("link", { name: "Set a password" }).count()) === 0,
    );
  });
};

export const run = async () => {
  const results = new Results("google sign-in");
  await dormantButton(results);
  await liveButton(results);
  await doneHappyPath(results);
  await doneErrors(results);
  await accountExists(results);
  await profileConnect(results);
  return results;
};
