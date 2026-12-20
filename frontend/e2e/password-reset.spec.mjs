// Password reset flow: the "Forgot password?" links, the neutral confirmation, the reset page
// states, and the rule that the token never leaves the URL fragment except in the confirm body.

import { BASE_URL, createState, installApiMocks, withPage } from "./support/harness.mjs";
import { Results } from "./support/runner.mjs";

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const TOKEN = `${"Ab3_-".repeat(8)}xyz`;
const NEW_PASSWORD = "correct-horse-battery";
const REQUEST_PATH = "/api/v1/auth/password-reset/request";
const CONFIRM_PATH = "/api/v1/auth/password-reset/confirm";

const json = (route, status, body) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });

/** Signed-out page with the reset endpoints mocked; every request is recorded. */
const openSignedOut = async (page, { confirmAnswer } = {}) => {
  const seen = { requests: [], confirmBodies: [], requestBodies: [] };
  await installApiMocks(page, createState(), { signedIn: false });
  page.on("request", (request) => {
    seen.requests.push({
      url: request.url(),
      body: request.postData() ?? "",
    });
  });
  await page.route(`**${REQUEST_PATH}`, (route) => {
    seen.requestBodies.push(JSON.parse(route.request().postData() ?? "{}"));
    return json(route, 202, { message: "ok" });
  });
  await page.route(`**${CONFIRM_PATH}`, (route) => {
    seen.confirmBodies.push(JSON.parse(route.request().postData() ?? "{}"));
    return confirmAnswer
      ? confirmAnswer(route)
      : json(route, 200, { message: "ok" });
  });
  return seen;
};

const fillNewPassword = async (page, password, confirmation = password) => {
  await page.locator("#password").fill(password);
  await page.locator("#confirmPassword").fill(confirmation);
};

const checkFocusRing = async (results, page, id, stage) => {
  const field = page.locator(`#${id}`);
  await field.focus();
  const shadow = await field.evaluate((input) => getComputedStyle(input).boxShadow);
  results.check(
    `${stage}: ${id} has a 2px focus ring`,
    /0px 0px 0px 2px(?:,|$)/.test(shadow),
    shadow,
  );
};

const formTops = (page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    return ["h1", "form input"].map(
      (selector) => document.querySelector(selector).getBoundingClientRect().top + window.scrollY,
    );
  });

const checkFormPosition = async (results, page, before, stage) => {
  const after = await formTops(page);
  results.check(
    `${stage}: heading and first input stay in place`,
    after.every((top, index) => Math.abs(top - before[index]) <= 1),
    JSON.stringify({ before, after }),
  );
};

const forgotLinksAndConfirmation = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const seen = await openSignedOut(page);
    await page.goto(`${BASE_URL}/?auth=login`);
    const dialog = page.getByRole("dialog");
    const link = dialog.getByRole("link", { name: "Forgot password?" });
    await link.waitFor();
    results.check("login dialog: has a Forgot password? link", true);
    await link.click();
    await page.waitForURL("**/forgot-password");
    // The URL changes before the lazy page mounts; until then #email is the sign-in dialog's field.
    await page.getByRole("heading", { name: "Reset your password" }).waitFor();

    await page.locator("#email").fill("someone@example.com");
    await page.locator("button[type=submit]").click();
    await page.getByRole("heading", { name: "Check your email" }).waitFor();
    const body = await page.locator("[role=status]").innerText();
    results.check(
      "forgot password: neutral confirmation names the address and the spam folder",
      body.includes("If an account exists for someone@example.com") &&
        body.includes("Spam"),
      body,
    );
    results.check(
      "forgot password: request body is { email, locale } with the interface language",
      JSON.stringify(seen.requestBodies) ===
        JSON.stringify([{ email: "someone@example.com", locale: "en" }]),
      JSON.stringify(seen.requestBodies),
    );
    results.check(
      "forgot password: the confirmation page asks search engines not to index it",
      (await page.locator('meta[name="robots"]').getAttribute("content"))?.includes("noindex") === true,
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    await installApiMocks(page, createState(), { signedIn: false });
    await page.route(`**${REQUEST_PATH}`, (route) =>
      json(route, 429, { error: "ThrottlerException: Too Many Requests", errorCode: "HTTP_EXCEPTION" }),
    );
    await page.goto(`${BASE_URL}/forgot-password`);
    await checkFocusRing(results, page, "email", "forgot password");
    const before = await formTops(page);
    await page.locator("#email").fill("invalid");
    await page.locator("button[type=submit]").click();
    await page.locator("#email-error").waitFor();
    await checkFormPosition(results, page, before, "forgot password validation");
    await page.locator("#email").fill("someone@example.com");
    await page.locator("button[type=submit]").click();
    const alert = page.getByRole("alert").first();
    await alert.waitFor();
    await checkFormPosition(results, page, before, "forgot password 429");
    results.check(
      "forgot password: a 429 shows the throttling message, not the confirmation",
      (await alert.innerText()).includes("Too many attempts") &&
        (await page.getByRole("heading", { name: "Check your email" }).count()) === 0,
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    await installApiMocks(page, createState(), { signedIn: false });
    await page.goto(`${BASE_URL}/dashboard`);
    await page.getByRole("link", { name: "Forgot password?" }).waitFor();
    results.check("in-place sign-in form: has a Forgot password? link", true);
    await checkFocusRing(results, page, "email", "in-place sign-in");
    await checkFocusRing(results, page, "password", "in-place sign-in");
  });
};

const resetHappyPath = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const seen = await openSignedOut(page);
    await page.goto(`${BASE_URL}/reset-password#token=${TOKEN}`);
    await page.locator("#password").waitFor();

    await page.waitForFunction(() => !location.hash);
    const urlAfterLoad = page.url();
    const storage = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    results.check(
      "reset page: the token is gone from the address bar after load",
      !urlAfterLoad.includes("token") && !urlAfterLoad.includes("#"),
      urlAfterLoad,
    );
    results.check(
      "reset page: the token is not written to localStorage or sessionStorage",
      !storage.includes(TOKEN),
    );

    await checkFocusRing(results, page, "password", "reset page");
    await checkFocusRing(results, page, "confirmPassword", "reset page");
    const before = await formTops(page);
    await fillNewPassword(page, NEW_PASSWORD, "something-else-entirely");
    await page.locator("button[type=submit]").click();
    await page.locator("#confirmPassword-error").waitFor();
    await checkFormPosition(results, page, before, "reset page mismatch");
    results.check(
      "reset page: mismatching passwords are refused before any request",
      seen.confirmBodies.length === 0,
    );

    await fillNewPassword(page, NEW_PASSWORD);
    await page.locator("button[type=submit]").click();
    await page.getByRole("heading", { name: "Password changed" }).waitFor();
    results.check(
      "reset page: the confirm body is exactly { token, password }",
      JSON.stringify(seen.confirmBodies) ===
        JSON.stringify([{ token: TOKEN, password: NEW_PASSWORD }]),
      JSON.stringify(seen.confirmBodies),
    );
    results.check(
      "reset page: the token appears in no request but the confirm body",
      seen.requests.every(
        (request) =>
          !request.url.includes(TOKEN) &&
          (request.url.includes(CONFIRM_PATH) || !request.body.includes(TOKEN)),
      ),
    );
    results.check(
      "reset page: success offers a login button and does not sign in",
      (await page.getByRole("button", { name: "Login" }).count()) === 1 &&
        (await page.evaluate(() => localStorage.getItem("auth_token"))) === null,
    );
  });
};

const resetInvalidStates = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const seen = await openSignedOut(page, {
      confirmAnswer: (route) =>
        json(route, 400, {
          error: "Invalid or expired token",
          errorCode: "PASSWORD_RESET_TOKEN_INVALID",
        }),
    });
    await page.goto(`${BASE_URL}/reset-password#token=${TOKEN}`);
    await fillNewPassword(page, NEW_PASSWORD);
    await page.locator("button[type=submit]").click();
    await page.getByRole("heading", { name: "This link no longer works" }).waitFor();
    results.check(
      "reset page: PASSWORD_RESET_TOKEN_INVALID shows the invalid-link state",
      seen.confirmBodies.length === 1,
    );
    await page.getByRole("button", { name: "Request a new link" }).click();
    await page.waitForURL("**/forgot-password");
    results.check("reset page: the invalid state leads to a new request", true);
  });

  for (const hash of ["", "#", "#token=short", `#token=${TOKEN}x`, `#token=${"!".repeat(43)}`]) {
    await withPage(DESKTOP, async (page) => {
      page.setDefaultTimeout(6000);
      const seen = await openSignedOut(page);
      await page.goto(`${BASE_URL}/reset-password${hash}`);
      await page.getByRole("heading", { name: "This link no longer works" }).waitFor();
      results.check(
        `reset page: fragment "${hash}" shows the invalid state without calling the API`,
        seen.confirmBodies.length === 0 && (await page.locator("#password").count()) === 0,
      );
    });
  }
};

export const run = async () => {
  const results = new Results("password reset");
  await forgotLinksAndConfirmation(results);
  await resetHappyPath(results);
  await resetInvalidStates(results);
  return results;
};
