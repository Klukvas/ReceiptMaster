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
  return results;
}
