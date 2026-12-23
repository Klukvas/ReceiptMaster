// The own 14-day Start trial in the app layout (TrialBanner):
//  - a running trial shows the days left, the date it ends, the retention note and "Buy Start"
//    on every page; "Buy Start" opens the checkout for the stored "pro" plan, never a plan change;
//  - billing off: the days left stay, nothing is sold;
//  - an eligible Free account gets "Start free trial" on the dashboard and settings only; the
//    start answers with the new status and the banner follows it;
//  - a refused start (409 TRIAL_UNAVAILABLE) says so and the banner shows "unavailable";
//  - "unavailable" is a plain note without buttons; a used trial shows nothing;
//  - the days left count calendar days to the printed end date, in local time;
//  - on the subscription tab the plan cards sell Start, so the banner has no second "Buy Start";
//  - the sidebar badge marks the trial; the banner fits a phone; uk plural forms.

import {
  BASE_URL,
  createState,
  enableBilling,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { subscriptionStatusFor } from "./support/fixtures.mjs";
import { Results, settle } from "./support/runner.mjs";

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 375, height: 812 };
const DAY_MS = 24 * 60 * 60 * 1000;
const CHECKOUT_FIXTURE = "/checkout-fixture";

/** Local noon `days` calendar days from today (the browser shares this process's time zone). */
const localNoonIn = (days) => {
  const date = new Date();
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, 12);
};

/** Start through the own trial: effective plan "pro", stored plan "free". */
export const trialStatus = (daysLeft, endsAt = localNoonIn(daysLeft)) => ({
  ...subscriptionStatusFor("pro"),
  paidPlan: "free",
  // Ends on the calendar day `daysLeft` from today, so the banner's count is exactly that.
  trial: { status: "active", endsAt: endsAt.toISOString() },
});

export const freeStatus = (trial) => ({ ...subscriptionStatusFor("free"), paidPlan: "free", trial });

/**
 * A signed-in account whose status the spec can swap (`state.status`); POSTs to
 * /subscription/* are recorded in `state.posted` and answered by `state.answer` when set.
 */
const withAccount = async (status, { billing = true, viewport = DESKTOP, language = "en", clockAt } = {}, run) =>
  withPage({ viewport }, async (page) => {
    page.setDefaultTimeout(8000);
    if (clockAt) await page.clock.setFixedTime(clockAt);
    if (billing) await enableBilling(page);
    const state = createState();
    state.status = status;
    state.posted = [];
    state.answer = null;
    state.handlers.push(async (route, { path, method, body }, json) => {
      if (path === "/billing/config") return await json(route, { billingEnabled: billing }), true;
      if (path === "/subscription/status") return await json(route, state.status), true;
      if (path === "/settings/onboarding-status")
        return await json(route, { data: { completed: true } }), true;
      if (method !== "POST" || !path.startsWith("/subscription/")) return false;
      state.posted.push({ path, body: body ? JSON.parse(body) : null });
      if (state.answer) {
        const { status: code, body: answer } = state.answer(path);
        return await json(route, answer, code), true;
      }
      return await json(route, { checkoutUrl: BASE_URL + CHECKOUT_FIXTURE, discountApplied: false }), true;
    });
    await installApiMocks(page, state);
    await page.addInitScript((lng) => localStorage.setItem("i18nextLng", lng), language);
    await page.route("**" + CHECKOUT_FIXTURE, (route) =>
      route.fulfill({ contentType: "text/plain", body: "Checkout" }),
    );
    return run(page, state);
  });

const open = async (page, path) => {
  await page.goto(BASE_URL + path, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle");
};

const banner = (page) => page.getByTestId("trial-banner");
const hasBanner = (page) => settle(async () => (await banner(page).count()) > 0, { timeoutMs: 1500 });

const checkActiveTrialBuysStart = (results) =>
  withAccount(trialStatus(12), {}, async (page, state) => {
    await open(page, "/dashboard");
    const region = banner(page);
    await region.waitFor();
    const text = await region.innerText();
    results.check(
      "active trial: the banner names the plan, the days left and the retention note",
      (await region.getAttribute("data-trial")) === "active" &&
        /Start trial: 12 days left/.test(text) &&
        /Free until /.test(text) &&
        /latest 10 documents of each type/.test(text),
      text,
    );
    results.check(
      "active trial: the sidebar badge says the plan is a trial",
      (await page.locator("#app-sidebar").getByText("Start · trial", { exact: true }).count()) === 1,
    );
    await region.getByRole("button", { name: "Buy Start", exact: true }).click();
    await page.waitForURL("**" + CHECKOUT_FIXTURE);
    results.check(
      "active trial: Buy Start opens the checkout for the stored Start plan, never a plan change",
      state.posted.length === 1 &&
        state.posted[0].path === "/subscription/checkout" &&
        JSON.stringify(state.posted[0].body) === '{"plan":"pro"}',
      JSON.stringify(state.posted),
    );
  });

const checkActiveTrialEverywhere = (results) =>
  withAccount(trialStatus(2), {}, async (page) => {
    await open(page, "/orders");
    await banner(page).waitFor();
    results.check(
      "active trial: the days left follow the user to other pages",
      /2 days left/.test(await banner(page).innerText()),
    );
  });

// 10:00 on 5 Jan to 11:00 on 7 Jan is 49 hours: three started days, but two calendar days.
const CLOCK_NOW = new Date(2027, 0, 5, 10, 0);
const CLOCK_END = new Date(2027, 0, 7, 11, 0);

const checkDaysLeftMatchTheEndDate = (results) =>
  withAccount(trialStatus(2, CLOCK_END), { clockAt: CLOCK_NOW }, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    const text = await banner(page).innerText();
    const printed = await page.evaluate((end) => new Date(end).toLocaleDateString("en-GB"), CLOCK_END.toISOString());
    results.check(
      "active trial: the days left agree with the printed end date (calendar days, local time)",
      /Start trial: 2 days left/.test(text) && text.includes(printed),
      text,
    );
  });

const checkSettingsSellsStartOnce = async (results) => {
  await withAccount(trialStatus(6), {}, async (page) => {
    await open(page, "/settings?tab=subscription");
    await banner(page).waitFor();
    const buyStart = page.getByRole("button", { name: "Buy Start", exact: true });
    await buyStart.first().waitFor();
    results.check(
      "settings subscription tab: the plan card sells Start and the banner has no second Buy Start",
      (await buyStart.count()) === 1 &&
        (await banner(page).getByRole("button").count()) === 0 &&
        /6 days left/.test(await banner(page).innerText()),
      String(await buyStart.count()),
    );
  });
  await withAccount(trialStatus(6), {}, async (page) => {
    await open(page, "/settings");
    await banner(page).waitFor();
    results.check(
      "settings without the plan cards: the banner keeps its Buy Start",
      (await banner(page).getByRole("button", { name: "Buy Start", exact: true }).count()) === 1,
    );
  });
};

const checkBillingOffSellsNothing = (results) =>
  withAccount(trialStatus(5), { billing: false }, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    results.check(
      "billing off: the trial banner stays and offers no purchase",
      (await banner(page).getByRole("button").count()) === 0 &&
        /5 days left/.test(await banner(page).innerText()),
    );
  });

const checkStartTrial = (results) =>
  withAccount(freeStatus({ status: "available" }), {}, async (page, state) => {
    await open(page, "/orders");
    results.check("available: no start offer outside the dashboard and settings", !(await hasBanner(page)));
    await open(page, "/dashboard");
    await banner(page).waitFor();
    results.check(
      "available: the dashboard offers a 14-day trial without a card",
      /Try Start free for 14 days/.test(await banner(page).innerText()) &&
        /No card needed/.test(await banner(page).innerText()),
    );
    state.answer = () => ({ status: 200, body: trialStatus(14) });
    await banner(page).getByRole("button", { name: "Start free trial" }).press("Enter");
    const started = await settle(
      async () => (await banner(page).getAttribute("data-trial")) === "active",
    );
    // The pressed button is gone with the offer; focus moves to the running trial, not <body>.
    const focusedOnBanner = await settle(async () =>
      page.evaluate(
        () => document.activeElement?.getAttribute("data-trial") === "active",
      ),
    );
    results.check(
      "available: after the start, keyboard focus is on the running trial, not <body>",
      focusedOnBanner,
      await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? "none"),
    );
    results.check(
      "available: starting posts once and the banner shows the running trial from the answer",
      started &&
        state.posted.map((post) => post.path).join() === "/subscription/trial" &&
        /14 days left/.test(await banner(page).innerText()),
      JSON.stringify(state.posted),
    );
  });

const checkRefusedStart = (results) =>
  withAccount(freeStatus({ status: "available" }), {}, async (page, state) => {
    await open(page, "/settings?tab=subscription");
    await banner(page).waitFor();
    state.answer = () => ({
      status: 409,
      body: { error: "The trial is not available right now", errorCode: "TRIAL_UNAVAILABLE" },
    });
    // The server now reports the refusal on the status read that follows.
    state.status = freeStatus({ status: "unavailable" });
    await banner(page).getByRole("button", { name: "Start free trial" }).click();
    const told = await settle(
      async () => (await page.getByText("The trial is not available right now. Please try again later.").count()) > 0,
    );
    const switched = await settle(
      async () => (await banner(page).getAttribute("data-trial")) === "unavailable",
    );
    results.check("a refused start is said in words and the banner turns to unavailable", told && switched);
  });

const checkUnavailableAndUsed = async (results) => {
  await withAccount(freeStatus({ status: "unavailable" }), {}, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    results.check(
      "unavailable: a plain note without buttons",
      (await banner(page).getByRole("button").count()) === 0 &&
        /not available right now/.test(await banner(page).innerText()),
    );
  });
  await withAccount(freeStatus(null), {}, async (page) => {
    await open(page, "/dashboard");
    results.check("a used trial shows no banner", !(await hasBanner(page)));
  });
};

const fitsPhone = async (page, name) => {
  const button = banner(page).getByRole("button", { name });
  const [buttonBox, bannerBox] = [await button.boundingBox(), await banner(page).boundingBox()];
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  return {
    fits:
      overflow <= 0 &&
      buttonBox !== null &&
      bannerBox !== null &&
      buttonBox.height >= 44 &&
      buttonBox.width > bannerBox.width * 0.8,
    detail: JSON.stringify({ overflow, buttonBox, bannerBox }),
  };
};

const checkPhoneLayout = async (results) => {
  await withAccount(trialStatus(9), { viewport: PHONE }, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    const { fits, detail } = await fitsPhone(page, "Buy Start");
    results.check("phone: the banner fits the screen and Buy Start is a full-width 44px target", fits, detail);
  });
  await withAccount(freeStatus({ status: "available" }), { viewport: PHONE }, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    const { fits, detail } = await fitsPhone(page, "Start free trial");
    results.check("phone: Start free trial is a full-width 44px target", fits, detail);
  });
};

const checkUkPlural = (results) =>
  withAccount(trialStatus(5), { language: "uk" }, async (page) => {
    await open(page, "/dashboard");
    await banner(page).waitFor();
    const text = await banner(page).innerText();
    results.check(
      "uk: the days left use the many-form and the buy button names Start",
      /залишилося 5 днів/.test(text) &&
        (await banner(page).getByRole("button", { name: "Купити Start" }).count()) === 1,
      text,
    );
  });

export async function run() {
  const results = new Results("trial banner");
  await checkActiveTrialBuysStart(results);
  await checkActiveTrialEverywhere(results);
  await checkDaysLeftMatchTheEndDate(results);
  await checkSettingsSellsStartOnce(results);
  await checkBillingOffSellsNothing(results);
  await checkStartTrial(results);
  await checkRefusedStart(results);
  await checkUnavailableAndUsed(results);
  await checkPhoneLayout(results);
  await checkUkPlural(results);
  return results;
}
