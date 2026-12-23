// Trial reminder opt-out: the /unsubscribe page reads its token from the URL fragment only,
// posts it in the body, shows the same neutral answer for a valid or an invalid link and sends
// no Referer; the Profile switch reads and writes /email/preferences.

import { BASE_URL, createState, installApiMocks, withPage } from "./support/harness.mjs";
import { Results } from "./support/runner.mjs";

const DESKTOP = { viewport: { width: 1280, height: 900 } };
const USER_ID = "0b6c2f8e-7d4a-4f1e-9c3b-5a6d7e8f9a0b";
const VALID_TOKEN = `1.${USER_ID}.${"Ab3_-".repeat(8)}xyz`;
const FORGED_TOKEN = `1.${USER_ID}.${"A".repeat(43)}`;
const UNSUBSCRIBE_PATH = "/email/unsubscribe";
const PREFERENCES_PATH = "/email/preferences";

/** The server answers 202 with one body whatever the token; so does this mock. */
const openUnsubscribe = async (page, url) => {
  const state = createState();
  const posted = [];
  state.handlers.push(async (route, request, json) => {
    if (request.path !== UNSUBSCRIBE_PATH) return false;
    posted.push({ method: request.method, search: request.search, body: request.body });
    await json(route, { message: "ok" }, 202);
    return true;
  });
  await installApiMocks(page, state, { signedIn: false });
  await page.goto(url);
  await page.getByRole("heading", { name: "Email settings" }).waitFor();
  return posted;
};

const confirmationText = async (page) => {
  const status = page.locator("[role=status]").filter({ hasText: "If this link was valid" });
  await status.waitFor();
  return status.innerText();
};

const unsubscribePage = async (results) => {
  let validText = "";
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const posted = await openUnsubscribe(page, `${BASE_URL}/unsubscribe#t=${VALID_TOKEN}`);
    validText = await confirmationText(page);
    results.check(
      "unsubscribe: the fragment token is posted once, in the JSON body, not in the query",
      posted.length === 1 &&
        posted[0].method === "POST" &&
        posted[0].search === "" &&
        JSON.stringify(JSON.parse(posted[0].body)) === JSON.stringify({ token: VALID_TOKEN }),
      JSON.stringify(posted),
    );
    results.check(
      "unsubscribe: the token is removed from the address bar",
      !page.url().includes(VALID_TOKEN) && !page.url().includes("#"),
      page.url(),
    );
    results.check(
      "unsubscribe: the page sends no Referer",
      (await page.locator('meta[name="referrer"]').getAttribute("content")) === "no-referrer",
    );
    results.check(
      "unsubscribe: the page asks search engines not to index it",
      (await page.locator('meta[name="robots"]').getAttribute("content"))?.includes("noindex") === true,
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const posted = await openUnsubscribe(page, `${BASE_URL}/unsubscribe#t=${FORGED_TOKEN}`);
    const forgedText = await confirmationText(page);
    results.check(
      "unsubscribe: a forged token is posted and gets exactly the same answer",
      posted.length === 1 && forgedText === validText,
      JSON.stringify({ forgedText, validText }),
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const posted = await openUnsubscribe(page, `${BASE_URL}/unsubscribe?t=${VALID_TOKEN}`);
    const text = await confirmationText(page);
    results.check(
      "unsubscribe: a token in the query string is never read or sent",
      posted.length === 0 && text === validText,
      JSON.stringify(posted),
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const state = createState();
    let attempts = 0;
    state.handlers.push(async (route, request, json) => {
      if (request.path !== UNSUBSCRIBE_PATH) return false;
      attempts += 1;
      if (attempts === 1) await json(route, { error: "down", errorCode: "HTTP_EXCEPTION" }, 503);
      else await json(route, { message: "ok" }, 202);
      return true;
    });
    await installApiMocks(page, state, { signedIn: false });
    await page.goto(`${BASE_URL}/unsubscribe#t=${VALID_TOKEN}`);
    const retry = page.getByRole("button", { name: "Try again" });
    await retry.waitFor();
    await retry.click();
    const text = await confirmationText(page);
    results.check(
      "unsubscribe: a failed request offers a retry that resends the same token",
      attempts === 2 && text === validText,
      String(attempts),
    );
  });
};

const SWITCH_SELECTOR = '[aria-labelledby="email-trial-reminders-label"]';

/** Mocks /email/preferences; a PATCH answers after `patchDelayMs` so a busy window is visible. */
const openProfile = async (page, { patchDelayMs = 0 } = {}) => {
  const state = createState();
  const patches = [];
  let optedOut = false;
  state.handlers.push(async (route, request, json) => {
    if (request.path !== PREFERENCES_PATH) return false;
    if (request.method === "PATCH") {
      const body = JSON.parse(request.body);
      patches.push(body);
      optedOut = body.lifecycleOptOut;
      if (patchDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, patchDelayMs));
    }
    await json(route, { lifecycleOptOut: optedOut });
    return true;
  });
  await installApiMocks(page, state);
  await page.goto(`${BASE_URL}/profile`);
  const toggle = page.getByRole("switch", { name: "Service reminders about the trial ending" });
  await toggle.waitFor();
  await waitUntilIdle(page);
  return { toggle, patches };
};

const waitUntilIdle = (page) =>
  page.waitForFunction(
    (selector) => document.querySelector(selector)?.getAttribute("aria-disabled") !== "true",
    SWITCH_SELECTOR,
  );

const waitForChecked = (page, checked) =>
  page.waitForFunction(
    ([selector, expected]) =>
      document.querySelector(selector)?.getAttribute("aria-checked") === expected,
    [SWITCH_SELECTOR, String(checked)],
  );

const profileSwitch = async (results) => {
  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const { toggle, patches } = await openProfile(page);
    results.check(
      "profile: reminders show as on while the account has not opted out",
      (await toggle.getAttribute("aria-checked")) === "true",
    );

    await toggle.click();
    await waitForChecked(page, false);
    results.check(
      "profile: switching off sends { lifecycleOptOut: true }",
      JSON.stringify(patches) === JSON.stringify([{ lifecycleOptOut: true }]),
      JSON.stringify(patches),
    );

    await waitUntilIdle(page);
    await toggle.click();
    await waitForChecked(page, true);
    results.check(
      "profile: switching back on sends { lifecycleOptOut: false }",
      JSON.stringify(patches) ===
        JSON.stringify([{ lifecycleOptOut: true }, { lifecycleOptOut: false }]),
      JSON.stringify(patches),
    );
    results.check(
      "profile: the switch says payment and security emails always arrive",
      (await page.getByText("Emails about payments and account security are always sent.").count()) === 1,
    );
  });

  await withPage(DESKTOP, async (page) => {
    page.setDefaultTimeout(6000);
    const { toggle, patches } = await openProfile(page, { patchDelayMs: 600 });
    await toggle.focus();
    await page.keyboard.press("Space");
    await page.waitForFunction(
      (selector) => document.querySelector(selector)?.getAttribute("aria-busy") === "true",
      SWITCH_SELECTOR,
    );
    await page.keyboard.press("Space");
    await waitForChecked(page, false);
    await waitUntilIdle(page);
    results.check(
      "profile: pressing Space twice while saving sends one request",
      JSON.stringify(patches) === JSON.stringify([{ lifecycleOptOut: true }]),
      JSON.stringify(patches),
    );
    const focused = await page.evaluate(
      (selector) => document.activeElement === document.querySelector(selector),
      SWITCH_SELECTOR,
    );
    results.check(
      "profile: keyboard focus stays on the switch after a Space toggle",
      focused,
      await page.evaluate(() => document.activeElement?.tagName ?? "none"),
    );
  });
};

export const run = async () => {
  const results = new Results("email unsubscribe");
  await unsubscribePage(results);
  await profileSwitch(results);
  return results;
};
