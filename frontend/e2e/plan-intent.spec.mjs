import {
  BASE_URL,
  createState,
  enableBilling,
  installApiMocks,
  startReceiptSocketServer,
  withPage,
} from "./support/harness.mjs";
import { subscriptionStatusFor, USER } from "./support/fixtures.mjs";
import { Results, settle } from "./support/runner.mjs";

const INTENT_KEY = "rm.planIntent";
const readIntent = (page) =>
  page.evaluate((key) => localStorage.getItem(key), INTENT_KEY);
const completeReceipt = (socket) =>
  socket.emit("receipt.completed", {
    receiptId: "pdf",
    orderId: "order",
    receiptNumber: "1",
  });

/** A signed-in account on `status`, with the receipt socket up; `seed` plants an intent before load. */
const withAccount = async (status, { seed = false, language = "en" } = {}, run) => {
  const socket = await startReceiptSocketServer();
  try {
    await withPage({ viewport: { width: 1280, height: 900 } }, async (page) => {
      page.setDefaultTimeout(8000);
      await enableBilling(page);
      const state = createState();
      state.handlers.push(async (route, { path }, json) => {
        if (path === "/subscription/status") await json(route, status);
        else if (path === "/billing/config")
          await json(route, { billingEnabled: true });
        else return false;
        return true;
      });
      await installApiMocks(page, state);
      await page.addInitScript((lng) => localStorage.setItem("i18nextLng", lng), language);
      if (seed)
        await page.addInitScript((key) => {
          if (!sessionStorage.getItem("intent-seeded")) {
            sessionStorage.setItem("intent-seeded", "1");
            localStorage.setItem(key, JSON.stringify({ plan: "pro", at: Date.now() }));
          }
        }, INTENT_KEY);
      await run(page, socket);
    });
  } finally {
    await socket.close();
  }
};

const checkLogoutForgetsIntent = (results) =>
  withAccount(subscriptionStatusFor("free"), {}, async (page) => {
    await page.goto(BASE_URL + "/?plan=start");
    await page.waitForURL("**/dashboard");
    results.check("a free account keeps the chosen plan", (await readIntent(page)) !== null);
    await page.getByRole("button", { name: "Logout" }).click();
    await page.waitForURL(BASE_URL + "/");
    results.check("logging out forgets the chosen plan", (await readIntent(page)) === null);
  });

const checkLiveAccountsDropIntent = async (results) => {
  const cases = [
    ["a paid account", subscriptionStatusFor("business")],
    [
      "a free account with a live subscription",
      { ...subscriptionStatusFor("free"), hasBillingSubscription: true, billingStatus: "active" },
    ],
  ];
  for (const [label, status] of cases)
    await withAccount(status, { seed: true }, async (page) => {
      await page.goto(BASE_URL + "/dashboard");
      const cleared = await settle(async () => (await readIntent(page)) === null);
      results.check(label + " loses the stored plan intent", cleared, String(await readIntent(page)));
    });
};

const checkReloadDoesNotReoffer = (results) =>
  withAccount(subscriptionStatusFor("free"), {}, async (page, socket) => {
    await page.goto(BASE_URL + "/?plan=start");
    await page.waitForURL("**/dashboard");
    await socket.waitForClient();
    await page.getByRole("button", { name: "View your chosen Start plan" }).waitFor();
    completeReceipt(socket);
    await page.getByRole("dialog", { name: "Your chosen plan: Start" }).waitFor();
    await page.reload();
    await page.waitForURL("**/dashboard");
    await settle(async () => socket.handshakeTokens().length >= 2);
    completeReceipt(socket);
    const reoffered = await settle(async () => (await page.getByRole("dialog").count()) > 0, { timeoutMs: 1500 });
    results.check(
      "after the offer was shown a reload offers nothing again",
      !reoffered &&
        (await readIntent(page)) === null &&
        (await page.getByRole("button", { name: /chosen/i }).count()) === 0,
    );
  });

// The UAH estimate belongs next to the plan prices; the chosen-plan buttons are the USD charge.
const checkUkOfferHasNoUah = (results) =>
  withAccount(subscriptionStatusFor("free"), { language: "uk" }, async (page, socket) => {
    await page.goto(BASE_URL + "/?plan=start");
    await page.waitForURL("**/dashboard");
    await socket.waitForClient();
    await page.getByRole("button", { name: /Переглянути обраний тариф/ }).waitFor();
    completeReceipt(socket);
    const offer = page.getByRole("dialog", { name: /Ваш обраний тариф/ });
    await offer.waitFor();
    const texts = await offer.locator("button:not([aria-label])").allInnerTexts();
    const planButtons = texts.filter((text) => text.includes("$"));
    results.check(
      "uk: the chosen-plan offer buttons carry USD prices and no hryvnia estimate",
      planButtons.length >= 1 && planButtons.every((text) => !text.includes("₴")),
      JSON.stringify(texts),
    );
  });

const PROMO_KEY = "rm.promoCode";
const readPromo = (page) => page.evaluate((key) => localStorage.getItem(key), PROMO_KEY);
const DAY_MS = 24 * 60 * 60 * 1000;
const trialStatus = (daysLeft) => ({
  ...subscriptionStatusFor("pro"),
  paidPlan: "free",
  trial: { status: "active", endsAt: new Date(Date.now() + daysLeft * DAY_MS).toISOString() },
});

/** Answers checkouts with `discountApplied` and records their bodies. */
const recordCheckouts = async (page, discountApplied) => {
  const bodies = [];
  await page.route("**/api/v1/subscription/checkout", async (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? "{}"));
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ checkoutUrl: BASE_URL + "/checkout-fixture", discountApplied }),
    });
  });
  await page.route("**/checkout-fixture", (route) =>
    route.fulfill({ contentType: "text/plain", body: "Checkout" }),
  );
  return bodies;
};

// ?promo=CODE on a public URL is kept for 7 days and sent with the checkout; a code Creem
// refuses is said on screen before the checkout replaces the page, and then forgotten.
const checkPromoRefusedIsSaid = (results) =>
  withAccount(subscriptionStatusFor("free"), {}, async (page) => {
    await page.goto(BASE_URL + "/blog?promo=SPRING-25");
    const stored = await settle(async () => JSON.parse((await readPromo(page)) ?? "{}").code === "SPRING-25");
    results.check("a ?promo= code on a public page is stored", stored, String(await readPromo(page)));
    const bodies = await recordCheckouts(page, false);
    await page.goto(BASE_URL + "/settings?tab=subscription");
    await page.getByText("Promo code SPRING-25 will be applied at checkout.").waitFor();
    await page.getByRole("button", { name: "Switch to Start", exact: true }).click();
    const notice = page.getByText("Promo code SPRING-25 was not accepted. The checkout will be at the full price.");
    await notice.waitFor();
    results.check(
      "a refused promo code is shown before the redirect, and the checkout carried it",
      !page.url().includes("checkout-fixture") &&
        bodies.length === 1 &&
        bodies[0].plan === "pro" &&
        bodies[0].discountCode === "SPRING-25",
      JSON.stringify(bodies),
    );
    await page.waitForURL("**/checkout-fixture", { timeout: 10000 });
    results.check("the refused code is forgotten after the redirect", (await readPromo(page)) === null);
  });

const checkPromoValidation = async (results) => {
  await withAccount(subscriptionStatusFor("free"), {}, async (page) => {
    await page.goto(BASE_URL + "/blog?promo=" + encodeURIComponent("bad code!"));
    await page.waitForLoadState("networkidle");
    results.check("a malformed promo code is not stored", (await readPromo(page)) === null);
  });
  await withAccount(subscriptionStatusFor("free"), {}, async (page) => {
    await page.addInitScript((key) => {
      localStorage.setItem(key, JSON.stringify({ code: "OLD", at: Date.now() - 8 * 24 * 60 * 60 * 1000 }));
    }, PROMO_KEY);
    const bodies = await recordCheckouts(page, false);
    await page.goto(BASE_URL + "/settings?tab=subscription");
    await page.getByRole("button", { name: "Switch to Start", exact: true }).click();
    await page.waitForURL("**/checkout-fixture");
    results.check(
      "a promo code older than 7 days is not sent",
      bodies.length === 1 && !("discountCode" in bodies[0]),
      JSON.stringify(bodies),
    );
  });
};

// The trial already gives Start: a stored Start intent says so instead of selling it, and the
// intent survives for when the trial ends.
const checkTrialCoversStartIntent = (results) =>
  withAccount(trialStatus(10), { seed: true }, async (page, socket) => {
    await page.goto(BASE_URL + "/dashboard");
    await socket.waitForClient();
    const note = page.getByTestId("plan-intent-trial");
    await note.waitFor();
    completeReceipt(socket);
    const offered = await settle(async () => (await page.getByRole("dialog").count()) > 0, { timeoutMs: 1500 });
    results.check(
      "trial: a Start intent shows the trial is on, offers no checkout and is kept",
      /Your chosen Start plan is already on: free trial until/.test(await note.innerText()) &&
        !offered &&
        (await page.getByRole("button", { name: /chosen/i }).count()) === 0 &&
        (await readIntent(page)) !== null,
    );
  });

export async function run() {
  const results = new Results("plan intent");
  for (const plan of ["free", "business"]) {
    const socket = await startReceiptSocketServer();
    try {
      await withPage(
        { viewport: { width: 1280, height: 900 } },
        async (page) => {
          await enableBilling(page);
          const state = createState();
          state.handlers.push(async (route, { path }, json) => {
            if (path === "/subscription/status")
              await json(route, subscriptionStatusFor(plan));
            else if (path === "/billing/config")
              await json(route, { billingEnabled: true });
            else if (path === "/auth/register")
              await json(route, {
                user: USER,
                access_token: "activation",
                refresh_token: "refresh",
              });
            else return false;
            return true;
          });
          await installApiMocks(page, state, { signedIn: plan !== "free" });
          if (plan === "free") {
            await page.goto(BASE_URL + "/?plan=xyz");
            await page.waitForURL(BASE_URL + "/");
            results.check(
              "unknown slug discarded",
              await page.evaluate(() => !localStorage.getItem("rm.planIntent")),
            );
            await page.goto(BASE_URL + "/?auth=register&plan=start");
            const dialog = page.getByRole("dialog");
            await dialog.locator("#email").fill("owner@example.com");
            await dialog.locator("#password").fill("Secure-Pass-1234");
            await dialog.locator("#confirmPassword").fill("Secure-Pass-1234");
            await dialog.locator('button[type="submit"]').click();
          } else await page.goto(BASE_URL + "/?plan=start");
          await page.waitForURL("**/dashboard");
          await socket.waitForClient();
          if (plan === "free")
            await page
              .getByRole("button", { name: "View your chosen Start plan" })
              .waitFor();
          const complete = () =>
            socket.emit("receipt.completed", {
              receiptId: "pdf",
              orderId: "order",
              receiptNumber: "1",
            });
          complete();
          const offer = page.getByRole("dialog", {
            name: "Your chosen plan: Start",
          });
          if (plan === "free") {
            await offer.waitFor();
            results.check(
              "selected plan appears first after registration",
              /Start/.test(await offer.getByRole("button").first().innerText()),
            );
            await offer
              .getByRole("button", { name: "Close", exact: true })
              .click();
            complete();
          }
          await page.waitForFunction(
            () => !localStorage.getItem("rm.planIntent"),
          );
          results.check(plan + " has no further offer", !(await offer.count()));
        },
      );
    } finally {
      await socket.close();
    }
  }
  await checkLogoutForgetsIntent(results);
  await checkLiveAccountsDropIntent(results);
  await checkReloadDoesNotReoffer(results);
  await checkUkOfferHasNoUah(results);
  await checkPromoRefusedIsSaid(results);
  await checkPromoValidation(results);
  await checkTrialCoversStartIntent(results);
  return results;
}
