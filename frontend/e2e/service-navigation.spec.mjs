import {
  BASE_URL,
  createState,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { makeOrder, paginated, PRODUCTS, USER } from "./support/fixtures.mjs";
import { Results, waitFor } from "./support/runner.mjs";

const desktop = { viewport: { width: 1280, height: 900 } };
const sidebar = (page, href) => page.locator(`#app-sidebar a[href="/${href}"]`);
const statusPath = "/settings/onboarding-status";
const shopQueries = (state) =>
  state.requests.filter((request) =>
    /^GET \/(orders\/dashboard\/|products(?:$|\/low-stock)|receipts$|recipients$)/.test(
      request,
    ),
  );

function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

async function redirect(results) {
  await withPage(desktop, async (page) => {
    const state = createState();
    const status = gate();
    state.handlers.push(async (route, { path }, json) => {
      if (path !== statusPath) return false;
      await status.promise;
      await json(route, { data: { completed: true, businessMode: "service" } });
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/dashboard");
    await waitFor(() => state.requests.includes("GET " + statusPath));
    const placeholder = (region) =>
      page
        .locator(region)
        .getByRole("status")
        .filter({ hasText: "Loading..." })
        .locator('[aria-hidden="true"]')
        .first();
    const navigation = placeholder("#app-sidebar nav");
    const content = placeholder("main");
    await Promise.all([navigation.waitFor(), content.waitFor()]);
    results.check(
      "slow status shows neutral placeholders in the sidebar and main content",
      (await navigation.isVisible()) &&
        (await content.isVisible()) &&
        !(await sidebar(page, "products").count()),
    );
    results.check(
      "pending mode starts no shop queries or goods navigation",
      !shopQueries(state).length &&
        !state.requests.includes("GET /orders") &&
        !(await sidebar(page, "suppliers").isVisible()),
      state.requests.join(", "),
    );
    status.release();
    await page.waitForURL("**/orders");
    await navigation.waitFor({ state: "detached" });
    await content.waitFor({ state: "detached" });
    await waitFor(() => state.requests.includes("GET /orders"));
    results.check(
      "service redirects without mounting the shop",
      !shopQueries(state).length,
      shopQueries(state).join(", "),
    );
    await checkNavigation(results, page, "desktop");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Open menu" }).click();
    await checkNavigation(results, page, "mobile");
  });
}

async function failedRefresh(results) {
  await withPage(desktop, async (page) => {
    const state = createState();
    let fail = false;
    state.handlers.push(async (route, { path }, json) => {
      if (path !== statusPath) return false;
      if (fail) await json(route, {}, 500);
      else await json(route, { completed: true, businessMode: "service" });
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/settings");
    await page.locator("#settings-tab-advanced").click();
    const services = page.getByRole("radio", { name: "Services" });
    await waitFor(() => services.isChecked());
    fail = true;
    const refresh = page.waitForResponse(
      (response) =>
        response.url().endsWith(statusPath) && response.status() === 500,
    );
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await (await refresh).finished();
    await page.waitForTimeout(250); // Allow query observers to render the error.
    results.check(
      "failed background refresh preserves the known service mode",
      (await services.isChecked()) &&
        !(await sidebar(page, "suppliers").count()) &&
        (await sidebar(page, "products").getAttribute("aria-label")) ===
          "Services",
    );
  });
}

async function checkNavigation(results, page, viewport) {
  await sidebar(page, "analytics").waitFor();
  results.check(
    viewport + " service navigation keeps Analytics and hides Suppliers",
    !(await sidebar(page, "suppliers").count()) &&
      (await sidebar(page, "products").getAttribute("aria-label")) ===
        "Services" &&
      (await sidebar(page, "recipients").getAttribute("aria-label")) ===
        "Clients",
  );
}

async function goods(results, code) {
  await withPage(desktop, async (page) => {
    const state = createState();
    state.handlers.push(async (route, { path }, json) => {
      if (path !== statusPath) return false;
      await json(route, { completed: true }, code);
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/dashboard");
    await sidebar(page, "suppliers").waitFor();
    await waitFor(() =>
      state.requests.includes("GET /orders/dashboard/total-turnover"),
    );
    results.check(
      "goods dashboard and labels after status " + code,
      state.requests.includes("GET /products") &&
        (await sidebar(page, "products").getAttribute("aria-label")) ===
          "Products" &&
        (await sidebar(page, "recipients").getAttribute("aria-label")) ===
          "Recipients",
      state.requests.join(", "),
    );
  });
}

async function wizard(results, skip) {
  await withPage(desktop, async (page) => {
    const state = createState();
    const save = gate();
    let completed = false;
    state.handlers.push(async (route, { path }, json) => {
      if (path === "/settings/onboarding-complete") {
        await save.promise;
        completed = true;
        await json(route, { completed });
      } else if (path === statusPath) {
        await json(route, { completed, businessMode: "service" });
      } else return false;
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/dashboard");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    if (skip) {
      // "What do you sell?" has no Skip: only the Goods path offers "Skip for now".
      await dialog.getByRole("button", { name: "Goods", exact: true }).click();
      await dialog.getByRole("button", { name: "Skip for now" }).click();
      await waitFor(() =>
        state.requests.includes("POST /settings/onboarding-complete"),
      );
      await page.keyboard.press("Escape");
      results.check(
        "an in-flight wizard stays mounted",
        await dialog.isVisible(),
      );
      save.release();
    } else await page.keyboard.press("Escape");
    await page.waitForURL("**/orders");
    results.check(
      "service redirects after " + (skip ? "Skip" : "dismissal"),
      !shopQueries(state).length && completed === skip,
      state.requests.join(", "),
    );
  });
}

async function openOptions(page, name) {
  await page
    .getByRole("button", { name: /create order/i })
    .first()
    .click();
  await page
    .getByRole("dialog")
    .locator('input[role="combobox"]')
    .first()
    .click();
  await page.getByRole("option").filter({ hasText: name }).first().waitFor();
}

async function switching(results) {
  await withPage(desktop, async (page) => {
    const draft = {
      ...makeOrder({ id: "draft-1", recipientName: "Buyer" }),
      status: "draft",
    };
    const state = createState([draft]);
    const status = gate();
    const save = gate();
    const retry = gate();
    const kinds = [];
    let mode = "goods";
    let puts = 0;
    state.handlers.push(async (route, { path, method, search, body }, json) => {
      if (path === statusPath) {
        await status.promise;
        await json(route, { completed: true, businessMode: mode });
      } else if (path === "/settings/business-mode" && method === "PUT") {
        puts++;
        await save.promise;
        if (puts === 1) await json(route, {}, 500);
        else {
          await retry.promise;
          mode = JSON.parse(body).businessMode;
          await json(route, { businessMode: mode });
        }
      } else if (path === "/products") {
        const kind = new URLSearchParams(search).get("kind");
        kinds.push(kind);
        const product =
          kind === "service"
            ? {
                ...PRODUCTS[0],
                id: "consulting",
                name: "Consulting",
                currency: "UAH",
                quantity: 0,
              }
            : PRODUCTS[0];
        await json(route, paginated([{ ...product, kind }]));
      } else if (path === "/products/" + PRODUCTS[2].id) {
        await json(route, { ...PRODUCTS[2], kind: "goods" });
      } else return false;
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/orders");
    await page
      .getByRole("button", { name: /create order/i })
      .first()
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[role="combobox"]').first().click();
    await waitFor(() => state.requests.includes("GET /recipients"));
    results.check(
      "no product list until mode resolves",
      kinds.length === 0,
      kinds.join(),
    );
    status.release();
    await page
      .getByRole("option")
      .filter({ hasText: PRODUCTS[0].name })
      .waitFor();
    results.check(
      "goods options request only goods",
      kinds.join() === "goods",
      kinds.join(),
    );
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await sidebar(page, "settings").click();
    await page.locator("#settings-tab-advanced").click();
    const services = page.getByRole("radio", { name: "Services" });
    const goods = page.getByRole("radio", { name: "Goods" });
    await goods.press("ArrowRight");
    await waitFor(async () => puts === 1 && (await services.isDisabled()));
    results.check(
      "keyboard switch disables both choices while pending",
      (await goods.isDisabled()) && (await services.isDisabled()),
    );
    save.release();
    await page.getByText("Could not save business mode. Try again.").waitFor();
    results.check(
      "failed switch preserves goods",
      (await goods.isChecked()) &&
        (await sidebar(page, "suppliers").isVisible()),
    );
    const focused = (radio) =>
      radio.evaluate((node) => node === document.activeElement);
    results.check(
      "failed switch restores focus to Goods",
      await focused(goods),
    );
    await page.keyboard.press("ArrowRight");
    await waitFor(async () => puts === 2 && (await services.isDisabled()));
    retry.release();
    await sidebar(page, "suppliers").waitFor({ state: "detached" });
    await waitFor(() => services.isEnabled());
    results.check(
      "successful switch focuses Services",
      await focused(services),
    );
    results.check(
      "successful retry updates preference",
      mode === "service" && (await services.isChecked()),
    );
    await sidebar(page, "orders").click();
    await openOptions(page, "Consulting");
    results.check(
      "fresh service options exclude cached goods",
      kinds.join() === "goods,service" &&
        !(await page
          .getByRole("option")
          .filter({ hasText: PRODUCTS[0].name })
          .count()),
      kinds.join(),
    );
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "More actions" }).first().click();
    await page.getByRole("menuitem", { name: /edit/i }).click();
    await dialog
      .getByText(PRODUCTS[2].name, { exact: false })
      .first()
      .waitFor();
    results.check(
      "editing retains a goods line in service mode",
      state.requests.includes("GET /products/" + PRODUCTS[2].id),
    );
  });
}

const accessToken = (sub) =>
  "e30." + Buffer.from(JSON.stringify({ sub })).toString("base64url") + ".mock";

async function tokenWriter(page, scenario) {
  // This observer belongs only to the old document. Remember even a brief
  // wizard mount across the reload, when the old DOM is no longer available.
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.querySelector('[role="dialog"]'))
        sessionStorage.setItem("old-profile-dialog", "yes");
    }).observe(document.body, { childList: true, subtree: true });
  });
  const writer =
    scenario === "same tab" ? page : await page.context().newPage();
  if (writer !== page) {
    await writer.route("**/token-change", (route) =>
      route.fulfill({ contentType: "text/html", body: "ok" }),
    );
    await writer.goto(BASE_URL + "/token-change");
  }
  return (token) =>
    writer.evaluate((value) => {
      localStorage.setItem("auth_token", value);
    }, token);
}

function replacementSession(page, state, scenario) {
  const previous = gate();
  const profile = gate();
  const other = { ...USER, id: "other-user", email: "other@example.com" };
  const replacement = accessToken(other.id);
  const incomplete = scenario === "completed to incomplete";
  const dashboard = incomplete || scenario === "goods to goods";
  const seen = {
    profileRequests: 0,
    newStatus: false,
    newTurnover: false,
    loads: 0,
  };
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      seen.loads++;
  });
  state.handlers.push(async (route, { path }, json) => {
    const isNew =
      route.request().headers().authorization === "Bearer " + replacement;
    if (path === "/auth/profile" && isNew) {
      seen.profileRequests++;
      await profile.promise;
      await json(route, other);
      return true;
    }
    if (isNew && path === "/orders/dashboard/total-turnover")
      seen.newTurnover = true;
    if (path !== statusPath) return false;
    if (isNew) seen.newStatus = true;
    else await previous.promise;
    await json(route, {
      completed: !(isNew && incomplete),
      businessMode: (isNew ? incomplete : !dashboard) ? "service" : "goods",
    });
    return true;
  });
  return { previous, profile, other, replacement, incomplete, dashboard, seen };
}

async function accountReplacement(results, scenario) {
  await withPage(desktop, async (page) => {
    const state = createState();
    const {
      previous,
      profile,
      other,
      replacement,
      incomplete,
      dashboard,
      seen,
    } = replacementSession(page, state, scenario);
    await installApiMocks(page, state, { signedIn: false });
    await page.addInitScript((token) => {
      if (!localStorage.getItem("auth_token"))
        localStorage.setItem("auth_token", token);
    }, accessToken(USER.id));
    if (scenario !== "late GET") previous.release();
    await page.goto(BASE_URL + (dashboard ? "/dashboard" : "/settings"));
    await waitFor(() => state.requests.includes("GET " + statusPath));
    if (dashboard) {
      await waitFor(() =>
        state.requests.includes("GET /orders/dashboard/total-turnover"),
      );
    } else if (scenario !== "late GET") {
      await page.locator("#settings-tab-advanced").click();
      await waitFor(() =>
        page.getByRole("radio", { name: "Services" }).isChecked(),
      );
    }
    const replace = await tokenWriter(page, scenario);
    if (scenario === "goods to goods") {
      await replace(accessToken(USER.id) + "-rotated");
      await page.waitForTimeout(650);
      results.check(
        "same-subject rotation keeps the dashboard",
        seen.loads === 1 && (await sidebar(page, "suppliers").isVisible()),
      );
    }
    await replace(replacement);
    await waitFor(() => seen.profileRequests > 0, {
      label: scenario + " profile after reload",
    });
    previous.release();
    results.check(
      scenario + " blocks account content until the new profile arrives",
      !seen.newStatus &&
        !seen.newTurnover &&
        !(await page.locator("#app-sidebar, [role=dialog]").count()),
    );
    profile.release();
    await sidebar(page, "profile").getByText(other.email).waitFor();
    await waitFor(() => seen.newStatus);
    if (incomplete) {
      await page.getByRole("dialog").waitFor();
      results.check(
        "only the replacement profile opens onboarding",
        !seen.newTurnover &&
          !(await page.evaluate(() =>
            sessionStorage.getItem("old-profile-dialog"),
          )),
      );
    } else {
      await sidebar(page, "suppliers").waitFor();
      if (!dashboard) await sidebar(page, "dashboard").click();
      await waitFor(() => seen.newTurnover);
    }
    results.check(
      scenario + " reloads once with a fresh account",
      seen.loads === 2 &&
        (await page.evaluate(
          () => performance.getEntriesByType("navigation")[0].type === "reload",
        )),
      state.requests.join(", "),
    );
  });
}

async function sharedMode(results, reenter = false) {
  await withPage(desktop, async (page) => {
    const writer = await page.context().newPage();
    const reader = createState();
    const refresh = gate();
    let businessMode = "goods";
    for (const tab of [page, writer]) {
      const state = tab === page ? reader : createState();
      state.handlers.push(async (route, { path, body }, json) => {
        if (path === "/settings/business-mode")
          businessMode = JSON.parse(body).businessMode;
        else if (path !== statusPath) return false;
        if (reenter && tab === page && businessMode === "service")
          await refresh.promise;
        await json(route, { completed: true, businessMode });
        return true;
      });
      await installApiMocks(tab, state);
      await tab.goto(BASE_URL + "/settings");
      await tab.locator("#settings-tab-advanced").click();
      await waitFor(() =>
        tab.getByRole("radio", { name: "Goods" }).isChecked(),
      );
    }
    const reads = () =>
      reader.requests.filter((r) => r === "GET " + statusPath).length;
    if (reenter) {
      await page.locator('footer a[href="/terms"]').click();
      await page.locator("#app-sidebar").waitFor({ state: "detached" });
    }
    const before = reads();
    await writer.getByRole("radio", { name: "Services" }).click();
    if (reenter) {
      await sidebar(writer, "suppliers").waitFor({ state: "detached" });
      await page.goBack();
      await waitFor(() => reads() > before, {
        label: "status on Back from Terms",
      });
      await sidebar(page, "dashboard").click();
      await page.waitForURL("**/dashboard");
      await page
        .locator("main")
        .getByRole("status")
        .filter({ hasText: "Loading..." })
        .waitFor();
      results.check(
        "dashboard waits for revalidation on Back",
        !shopQueries(reader).length,
      );
      refresh.release();
      await page.waitForURL("**/orders");
      results.check(
        "Back from Terms recovers a missed mode change without shop queries",
        !(await sidebar(page, "suppliers").count()) &&
          !shopQueries(reader).length,
        reader.requests.join(", "),
      );
      return;
    }
    await waitFor(
      () => page.getByRole("radio", { name: "Services" }).isChecked(),
      { label: "background tab receives the saved preference before focus" },
    );
    results.check(
      "same-account save refreshes the other tab without focus",
      reads() > before && !(await sidebar(page, "suppliers").count()),
      reader.requests.join(", "),
    );
    await page.bringToFront();
    await sidebar(page, "dashboard").click();
    await page.waitForURL("**/orders");
    results.check(
      "the synchronized tab skips shop queries on dashboard navigation",
      !shopQueries(reader).length,
      reader.requests.join(", "),
    );
    // A change on another device has no local storage event.
    businessMode = "goods";
    const prior = reads();
    await page.waitForTimeout(1100); // Outside useOnReturnToTab's dedupe window.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await sidebar(page, "suppliers").waitFor();
    results.check(
      "focus refreshes a preference changed elsewhere",
      reads() > prior,
    );
  });
}

// A failed first read leaves the choice unknown: no radio is checked until Retry loads it.
async function settingsLoadFailure(results) {
  await withPage(desktop, async (page) => {
    const state = createState();
    let down = true;
    state.handlers.push(async (route, { path }, json) => {
      if (path !== statusPath) return false;
      if (down) await json(route, {}, 500);
      else await json(route, { completed: true, businessMode: "service" });
      return true;
    });
    await installApiMocks(page, state);
    await page.goto(BASE_URL + "/settings");
    await page.locator("#settings-tab-advanced").click();
    const alert = page
      .getByRole("alert")
      .filter({ hasText: "Could not load business mode." });
    await alert.waitFor();
    const services = page.getByRole("radio", { name: "Services" });
    const goods = page.getByRole("radio", { name: "Goods" });
    results.check(
      "failed status read shows an alert and leaves both modes unchecked and disabled",
      !(await goods.isChecked()) &&
        !(await services.isChecked()) &&
        (await goods.isDisabled()) &&
        (await services.isDisabled()) &&
        !state.requests.includes("PUT /settings/business-mode"),
    );
    down = false;
    await alert.getByRole("button", { name: "Retry" }).click();
    await waitFor(() => services.isChecked());
    results.check(
      "Retry loads the saved mode and enables the choice",
      !(await alert.count()) &&
        (await services.isEnabled()) &&
        !(await goods.isChecked()),
    );
  });
}

export async function run() {
  const results = new Results("service-navigation");
  for (const scenario of [
    "cross tab",
    "same tab",
    "late GET",
    "goods to goods",
    "completed to incomplete",
  ])
    await accountReplacement(results, scenario);
  await sharedMode(results);
  await sharedMode(results, true);
  await failedRefresh(results);
  await settingsLoadFailure(results);
  await redirect(results);
  await goods(results, 200);
  await goods(results, 500);
  await switching(results);
  await wizard(results, false);
  await wizard(results, true);
  return results;
}
