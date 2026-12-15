// The onboarding wizard against a mocked API that behaves like the idempotent
// backend: a create with a known Idempotency-Key replays the stored entity.
// Every request is logged, so the checks count exactly what reached the server.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_URL,
  createState,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { makeOrder, paginated } from "./support/fixtures.mjs";
import { Results, waitFor } from "./support/runner.mjs";

const LOCALES_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../src/locales",
);
const VIEWPORT = { width: 1280, height: 900 };
const DB_ERROR = {
  error:
    'duplicate key value violates unique constraint "IDX_products_user_name"',
  errorCode: "INTERNAL_SERVER_ERROR",
};
const STEP_HEADINGS = [
  "Company Information",
  "Document Design",
  "First Product",
  "First Customer",
];
const UNCONFIRMED = "We couldn't confirm the save. Retry is safe.";
const FINISH_FAILED = "Couldn't finish setup. Retry.";
const SKIP_FAILED =
  "Couldn't save that you skipped setup. It will be offered again next time.";
const SAVE_CLAIMS = /pdf|receipt|invoice|чек|квитанц|рахун|сч[её]т/i;

const deferred = () => {
  let release;
  const promise = new Promise((resolveGate) => {
    release = resolveGate;
  });
  return { promise, release };
};

/**
 * A stateful mock of the endpoints the wizard writes to. `plan.products` /
 * `plan.recipients` hold one behaviour per create (consumed in order):
 * "error" answers 500, "lose" stores the entity then drops the response,
 * a promise holds the response until it resolves. `plan.complete` holds the
 * statuses for POST /settings/onboarding-complete.
 */
const installBackend = async (page, plan = {}) => {
  const log = [];
  let completed = false;
  const stored = { products: new Map(), recipients: new Map() };
  const entities = { products: [], recipients: [] };
  const orderId = "00000000-0000-4000-8000-000000000001";
  const orders = new Map();
  const queues = {
    products: [...(plan.products ?? [])],
    recipients: [...(plan.recipients ?? [])],
    complete: [...(plan.complete ?? [])],
  };

  await installApiMocks(page, createState());
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1", "");
    const method = request.method();
    const send = (body, status = 200, headers = {}) =>
      route.fulfill({
        status,
        headers,
        contentType: "application/json",
        body: JSON.stringify(body),
      });

    if (path === "/settings/onboarding-status") return send({ completed });
    if (path === "/settings/onboarding-complete" && method === "POST") {
      log.push({ method, path });
      const status = queues.complete.shift() ?? 200;
      completed = completed || status === 200;
      return status === 200
        ? send({ completed: true })
        : send({ error: "Internal server error", errorCode: "INTERNAL_SERVER_ERROR" }, status);
    }

    if (path === "/settings/company-info" && method === "POST") {
      log.push({ method, path, body: request.postDataJSON() });
      return send({});
    }
    if (path === "/orders" && method === "POST") {
      const key = request.headers()["idempotency-key"];
      const body = request.postDataJSON();
      log.push({ method, path, key, body });
      if (orders.has(key)) return send(orders.get(key), 201);
      if (plan.order === "stock") return send({ error: "Stock changed", errorCode: "PRODUCT_QUANTITY_CONFLICT" }, 409);
      if (plan.order === "refuse") return send({ errorCode: "ORDER_MONTHLY_LIMIT_EXCEEDED" }, 402);
      const product = entities.products.find(p => p.id === body.items[0].productId);
      if (!product || product.quantity < body.items[0].qty) return send({}, 409);
      product.quantity -= body.items[0].qty;
      const order = { ...makeOrder({ id: orderId, recipientName: "Example" }), status: "draft" };
      orders.set(key, order);
      if (plan.order === "lose") return route.abort("failed");
      return send(order, 201);
    }
    if (path === "/orders/" + orderId && method === "GET") {
      log.push({ method, path });
      return send([...orders.values()][0]);
    }

    const [, collection, id] = path.split("/");
    if (collection !== "products" && collection !== "recipients") {
      return route.fallback();
    }
    if (method === "GET" && !id) return send(paginated(entities[collection]));
    if (method === "GET" && id) {
      const entity = entities[collection].find((row) => row.id === id);
      return entity ? send(entity) : send({}, 404);
    }

    const body = request.postDataJSON();
    const key = request.headers()["idempotency-key"];
    log.push({ method, path, key, body });

    if (method === "PATCH" && id) {
      const index = entities[collection].findIndex((row) => row.id === id);
      const { expectedQuantity, ...changes } = body;
      // The Stage 4 stock contract: nothing applies when stock moved.
      if (
        expectedQuantity !== undefined &&
        entities[collection][index].quantity !== expectedQuantity
      ) {
        return send(
          { error: "Stock changed", errorCode: "PRODUCT_QUANTITY_CONFLICT" },
          409,
        );
      }
      entities[collection][index] = { ...entities[collection][index], ...changes };
      return send(entities[collection][index]);
    }
    if (method !== "POST" || id) return route.fallback();

    const behaviour = queues[collection].shift();
    if (behaviour === "error") return send(DB_ERROR, 500);
    if (behaviour instanceof Promise) await behaviour;
    if (key && stored[collection].has(key)) {
      return send(stored[collection].get(key), 201, {
        "x-idempotency-replayed": "true",
      });
    }
    const entity = {
      ...body,
      id: `${collection}-${entities[collection].length + 1}`,
      created_at: "2026-10-29T10:00:00.000Z",
      updated_at: "2026-10-29T10:00:00.000Z",
    };
    entities[collection].push(entity);
    if (key) stored[collection].set(key, entity);
    // The server committed; only the answer is lost on the way back.
    if (behaviour === "lose") return route.abort("failed");
    return send(entity, 201);
  });

  const calls = (method, pathPrefix) =>
    log.filter((call) => call.method === method && call.path.startsWith(pathPrefix));
  return { log, entities, calls };
};

const heading = (page, step) =>
  page.getByRole("heading", { name: STEP_HEADINGS[step] });

const atStep = (page, step) =>
  heading(page, step)
    .waitFor()
    .then(() => true)
    .catch(() => false);

const button = (page, name) => page.getByRole("button", { name, exact: true });

const openAtProductStep = async (page) => {
  await page.goto(`${BASE_URL}/dashboard`);
  await heading(page, 0).waitFor();
  await button(page, "Continue").click();
  await heading(page, 1).waitFor();
  await button(page, "Continue").click();
  await heading(page, 2).waitFor();
};

const fillProduct = async (page, name) => {
  await page.getByLabel("Product Name").fill(name);
  await page.getByLabel("Sale Price (UAH)").fill("26");
  await page.getByLabel("Quantity").fill("10");
};

const noticeText = (page) =>
  page
    .getByTestId("onboarding-notice")
    .innerText()
    .catch(() => "");

const revisitReusesEntities = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const backend = await installBackend(page, { complete: [500, 200] });
    await openAtProductStep(page);
    await fillProduct(page, "Arabica beans");
    await button(page, "Continue").click();
    await heading(page, 3).waitFor();

    await button(page, "Back").click();
    await heading(page, 2).waitFor();
    // The form fills from the saved step a moment after the heading renders.
    let restored = false;
    let lastSeen = "";
    for (let attempt = 0; attempt < 20 && !restored; attempt += 1) {
      lastSeen = await page.getByLabel("Product Name").inputValue();
      restored = lastSeen === "Arabica beans";
      if (!restored) await page.waitForTimeout(100);
    }
    results.check(
      "revisit: going back shows the saved product's values",
      restored,
      `Product Name showed "${lastSeen}"`,
    );
    await button(page, "Continue").click();
    const advancedUnchanged = await atStep(page, 3);
    results.check(
      "revisit: Back then Next without changes sends no request",
      advancedUnchanged &&
        backend.calls("POST", "/products").length === 1 &&
        backend.calls("PATCH", "/products").length === 0,
      JSON.stringify(backend.log),
    );

    await button(page, "Back").click();
    await page.getByLabel("Product Name").fill("Arabica beans 1kg");
    await button(page, "Continue").click();
    await heading(page, 3).waitFor();
    const patches = backend.calls("PATCH", "/products");
    results.check(
      "revisit: a renamed product is PATCHed with only its name, never re-created",
      backend.calls("POST", "/products").length === 1 &&
        patches.length === 1 &&
        patches[0].path === "/products/products-1" &&
        JSON.stringify(patches[0].body) === JSON.stringify({ name: "Arabica beans 1kg" }),
      JSON.stringify(backend.log),
    );
    results.check(
      "revisit: the first create carried an Idempotency-Key",
      typeof backend.calls("POST", "/products")[0]?.key === "string",
      JSON.stringify(backend.calls("POST", "/products")),
    );

    await page.getByLabel("Name", { exact: true }).fill("Olena Kovalenko");
    await page.getByLabel("Email").fill("olena@example.com");
    const finish = button(page, "Get started");
    const finishCopy = await finish.innerText();
    results.check(
      "finish: the button does not promise a PDF or a receipt",
      !SAVE_CLAIMS.test(finishCopy),
      finishCopy,
    );
    await finish.click();
    await waitFor(async () => (await noticeText(page)).includes(FINISH_FAILED), {
      label: "the completion failure notice",
    }).catch(() => undefined);
    results.check(
      "finish: a failed completion keeps the modal open and says so",
      (await heading(page, 3).isVisible()) &&
        (await noticeText(page)).includes(FINISH_FAILED) &&
        (await page.getByLabel("Name", { exact: true }).inputValue()) ===
          "Olena Kovalenko",
      await noticeText(page),
    );

    await page
      .getByTestId("onboarding-notice")
      .getByRole("button", { name: "Retry" })
      .click();
    const closed = await heading(page, 3)
      .waitFor({ state: "detached" })
      .then(() => true)
      .catch(() => false);
    results.check(
      "finish: Retry completes without creating the recipient again",
      closed &&
        backend.calls("POST", "/recipients").length === 1 &&
        backend.calls("PATCH", "/recipients").length === 0 &&
        backend.calls("POST", "/settings/onboarding-complete").length === 2,
      JSON.stringify(backend.log),
    );
    results.check(
      "finish: exactly one product and one recipient exist",
      backend.entities.products.length === 1 &&
        backend.entities.recipients.length === 1,
      JSON.stringify(backend.entities),
    );
  });
};

const saveIsSingleFlight = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const gate = deferred();
    const backend = await installBackend(page, { products: [gate.promise] });
    await openAtProductStep(page);
    await fillProduct(page, "Pour-over dripper");

    // Two clicks in one task: the second lands before React re-renders the
    // disabled button, so only an in-flight guard can stop it.
    await page.evaluate(() => {
      const next = [...document.querySelectorAll("button")].find(
        (element) => element.textContent.trim() === "Continue",
      );
      next.click();
      next.click();
    });
    await waitFor(() => backend.calls("POST", "/products").length >= 1, {
      label: "the product create",
    });

    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const skip = [...document.querySelectorAll("button")].find(
        (element) => element.textContent.trim() === "Skip for now",
      );
      skip.click();
    });
    await page.getByRole("button", { name: "Close" }).click();
    results.check(
      "in flight: Escape, Skip and Close neither close the modal nor complete onboarding",
      (await heading(page, 2).isVisible()) &&
        backend.calls("POST", "/settings/onboarding-complete").length === 0,
      JSON.stringify(backend.log),
    );
    results.check(
      "in flight: Skip and Back are disabled while saving",
      (await button(page, "Skip for now").isDisabled()) &&
        (await button(page, "Back").isDisabled()),
    );

    gate.release();
    const advanced = await atStep(page, 3);
    results.check(
      "in flight: a double click on Next sends one create",
      advanced && backend.calls("POST", "/products").length === 1,
      JSON.stringify(backend.log),
    );
  });
};

const failedSaveKeepsInput = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const backend = await installBackend(page, { products: ["error"] });
    await openAtProductStep(page);
    await fillProduct(page, "Arabica beans");
    await button(page, "Continue").click();
    await page.getByTestId("onboarding-notice").waitFor();

    const text = await noticeText(page);
    const shown = {
      onStep: await heading(page, 2).isVisible(),
      name: await page.getByLabel("Product Name").inputValue(),
      price: await page.getByLabel("Sale Price (UAH)").inputValue(),
      quantity: await page.getByLabel("Quantity").inputValue(),
    };
    results.check(
      "500: the step and every typed value stay",
      shown.onStep &&
        shown.name === "Arabica beans" &&
        shown.price === "26" &&
        shown.quantity === "10",
      JSON.stringify(shown),
    );
    results.check(
      "500: a friendly message, without database text",
      text.includes("Internal server error") && !text.includes("duplicate key"),
      text,
    );

    await page.getByLabel("Product Name").fill("Arabica beans (new lot)");
    await button(page, "Continue").click();
    const advanced = await atStep(page, 3);
    const posts = backend.calls("POST", "/products");
    results.check(
      "500: the next attempt sends the corrected form and advances",
      advanced &&
        posts.length === 2 &&
        posts[1].body.name === "Arabica beans (new lot)" &&
        backend.entities.products.length === 1,
      JSON.stringify(posts),
    );
  });
};

const lostResponseRetriesSameKey = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const backend = await installBackend(page, { products: ["lose"] });
    await openAtProductStep(page);
    await fillProduct(page, "Moka pot");
    await button(page, "Continue").click();
    await waitFor(async () => (await noticeText(page)).includes(UNCONFIRMED), {
      label: "the unconfirmed-save notice",
    }).catch(() => undefined);
    results.check(
      "lost response: the save is reported as unconfirmed and the step stays",
      (await noticeText(page)).includes(UNCONFIRMED) &&
        (await heading(page, 2).isVisible()),
      await noticeText(page),
    );

    // Edited after the lost answer: the retry repeats the original request,
    // then PATCHes the difference onto the entity it turns out to have created.
    await page.getByLabel("Product Name").fill("Moka pot 6 cups");
    await page
      .getByTestId("onboarding-notice")
      .getByRole("button", { name: "Retry" })
      .click();
    const advanced = await atStep(page, 3);
    const [first, retry] = backend.calls("POST", "/products");
    const patches = backend.calls("PATCH", "/products");
    results.check(
      "lost response: Retry resends the same request with the same Idempotency-Key",
      advanced &&
        backend.calls("POST", "/products").length === 2 &&
        typeof first?.key === "string" &&
        retry?.key === first.key &&
        JSON.stringify(retry.body) === JSON.stringify(first.body),
      JSON.stringify(backend.calls("POST", "/products")),
    );
    results.check(
      "lost response: one product exists, renamed by a PATCH",
      backend.entities.products.length === 1 &&
        patches.length === 1 &&
        JSON.stringify(patches[0].body) === JSON.stringify({ name: "Moka pot 6 cups" }) &&
        backend.entities.products[0].name === "Moka pot 6 cups",
      JSON.stringify({ entities: backend.entities, patches }),
    );
  });
};

const stockConflictKeepsInput = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const backend = await installBackend(page);
    await openAtProductStep(page);
    await fillProduct(page, "Filter papers");
    await button(page, "Continue").click();
    await heading(page, 3).waitFor();

    // An order elsewhere took 2 of the 10 while the wizard was open.
    backend.entities.products[0] = { ...backend.entities.products[0], quantity: 8 };
    await button(page, "Back").click();
    await page.getByLabel("Quantity").fill("15");
    await button(page, "Continue").click();
    await page.getByTestId("onboarding-notice").waitFor();
    const text = await noticeText(page);
    const [first] = backend.calls("PATCH", "/products");
    results.check(
      "stock conflict: the PATCH carried the saved stock as expectedQuantity",
      first?.body?.quantity === 15 && first?.body?.expectedQuantity === 10,
      JSON.stringify(first),
    );
    results.check(
      "stock conflict: the step keeps 15 and names the server's 8",
      (await heading(page, 2).isVisible()) &&
        (await page.getByLabel("Quantity").inputValue()) === "15" &&
        /\b8\b/.test(text) &&
        /\b15\b/.test(text),
      text,
    );

    await button(page, "Continue").click();
    const advanced = await atStep(page, 3);
    const second = backend.calls("PATCH", "/products")[1];
    results.check(
      "stock conflict: saving again overwrites knowingly against 8, without a new create",
      advanced &&
        second?.body?.expectedQuantity === 8 &&
        backend.entities.products[0].quantity === 15 &&
        backend.calls("POST", "/products").length === 1,
      JSON.stringify(backend.log),
    );
  });
};

const failedSkipIsNotSuccess = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    const backend = await installBackend(page, { complete: [500] });
    await page.goto(`${BASE_URL}/dashboard`);
    await heading(page, 0).waitFor();
    await button(page, "Skip for now").click();
    const toastShown = await page
      .getByText(SKIP_FAILED)
      .waitFor()
      .then(() => true)
      .catch(() => false);
    const closed = await heading(page, 0)
      .waitFor({ state: "detached" })
      .then(() => true)
      .catch(() => false);
    results.check(
      "skip: a failed skip closes the wizard and says it will be offered again",
      toastShown &&
        closed &&
        backend.calls("POST", "/settings/onboarding-complete").length === 1,
      JSON.stringify(backend.log),
    );
  });
};

const finishCopyInEveryLocale = (results) => {
  const copies = ["en", "ru", "uk"].map((locale) => {
    const translation = JSON.parse(
      readFileSync(resolve(LOCALES_DIR, locale, "translation.json"), "utf8"),
    );
    return `${locale}: ${translation.onboarding.finish}`;
  });
  results.check(
    "finish copy: no locale promises a PDF or a receipt",
    copies.every((copy) => !SAVE_CLAIMS.test(copy.slice(4))),
    copies.join(" | "),
  );
};

// A scenario that throws is one failed check, and the remaining scenarios still run.
const scenario = async (results, name, body) => {
  try {
    await body(results);
  } catch (error) {
    results.fail(`${name}: ran to the end`, String(error?.message ?? error).split("\n")[0]);
  }
};

/** The Skip/Next footer must stay on screen however short the window is. */
const footerStaysVisible = async (results) => {
  for (const viewport of [
    { width: 1024, height: 600 },
    { width: 320, height: 568 },
  ]) {
    await withPage({ viewport }, async (page) => {
      page.setDefaultTimeout(5000);
      await installBackend(page);
      await page.goto(`${BASE_URL}/dashboard`);
      await heading(page, 0).waitFor();
      const box = await button(page, "Continue").boundingBox();
      results.check(
        `footer: Continue is inside a ${viewport.width}x${viewport.height} window`,
        Boolean(box) && box.y + box.height <= viewport.height && box.y >= 0,
        JSON.stringify(box),
      );
    });
  }
};

// The first field takes focus a frame after a step opens. When that frame is late, it must not
// pull focus back from a field the person has already moved to (typed text went into the name).
const focusIsNotStolen = async (results) => {
  await withPage({ viewport: VIEWPORT }, async (page) => {
    page.setDefaultTimeout(5000);
    await page.addInitScript(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) =>
        raf(() => setTimeout(() => callback(performance.now()), 600));
    });
    await installBackend(page, {});
    await openAtProductStep(page);
    await page.getByLabel("Sale Price (UAH)").focus();
    await page.waitForTimeout(900);
    results.check(
      "a late first-field focus does not take focus from the field being used",
      (await page.evaluate(() => document.activeElement?.getAttribute("placeholder"))) === "0.00",
    );
  });
};

const activation = async results => {
  for (const mode of ["success", "lose", "refuse", "skip", "zero"]) {
    await withPage({ viewport: VIEWPORT }, async page => {
      const backend = await installBackend(page, { order: mode });
      await page.goto(BASE_URL + "/dashboard");
      await page.getByLabel("Company Name", { exact: true }).fill("Acme");
      await page.getByLabel("EDRPOU / RNOKPP", { exact: true }).fill("12345678");
      await page.getByLabel("IBAN", { exact: true }).fill("ua21 3223130000026007233566001");
      await button(page, "Continue").click();
      await heading(page, 1).waitFor();
      const company = backend.calls("POST", "/settings/company-info")[0]?.body;
      results.check(mode + " normalized requisites", company?.companyTaxId === "12345678" &&
        company.companyTaxIdKind === "edrpou" && company.companyIban === "UA213223130000026007233566001");
      if (mode === "success") {
        await button(page, "Back").click();
        await page.getByLabel("EDRPOU / RNOKPP", { exact: true }).fill("");
        await page.getByLabel("IBAN", { exact: true }).fill("");
        await button(page, "Continue").click();
        await heading(page, 1).waitFor();
        const cleared = backend.calls("POST", "/settings/company-info").at(-1)?.body;
        results.check("revisiting company details clears both requisites and the tax ID kind",
          cleared?.companyTaxId === "" && cleared.companyTaxIdKind === null && cleared.companyIban === "");
      }
      await button(page, "Continue").click();
      await heading(page, 2).waitFor();
      if (mode !== "skip") {
        await fillProduct(page, "Coffee");
        if (mode === "zero") await page.getByLabel("Quantity").fill("0");
      }
      await button(page, "Continue").click();
      await heading(page, 3).waitFor();
      await page.getByLabel("Name", { exact: true }).fill("Example");
      const views = [];
      page.on("framenavigated", frame => views.push(frame.url()));
      await button(page, "Get started").click();
      if (mode === "lose") await page.getByTestId("onboarding-notice").getByRole("button", { name: "Retry" }).click();
      await heading(page, 3).waitFor({ state: "detached" });
      const calls = backend.calls("POST", "/orders");
      const expected = mode === "lose" ? 2 : ["skip", "zero"].includes(mode) ? 0 : 1;
      results.check(mode + " draft POST and key", calls.length === expected &&
        (!expected || (calls[0].key && new Set(calls.map(c => c.key)).size === 1 && calls.every(c => c.body.items.length === 1 && c.body.items[0].qty === 1))));
      if (mode === "success" || mode === "lose") {
        await page.getByRole("button", { name: "Confirm Order", exact: true }).waitFor();
        results.check(mode + " navigates to draft and deducts once", views.some(url => url.includes("/orders?view=")) &&
          backend.entities.products[0].quantity === 9 && !page.url().includes("view="));
      } else results.check(mode + " finishes on dashboard", backend.calls("POST", "/settings/onboarding-complete").length === 1 && page.url().endsWith("/dashboard"));
    });
  }
};

// A stock conflict on the sample order is not worth blocking setup: the wizard finishes and says so.
const draftOrderStockConflict = async results => {
  await withPage({ viewport: VIEWPORT }, async page => {
    const backend = await installBackend(page, { order: "stock" });
    await openAtProductStep(page);
    await fillProduct(page, "Coffee");
    await button(page, "Continue").click();
    await heading(page, 3).waitFor();
    await page.getByLabel("Name", { exact: true }).fill("Example");
    await button(page, "Get started").click();
    await heading(page, 3).waitFor({ state: "detached" });
    const toast = page.getByText("Setup can finish, but the sample order could not be created.");
    results.check("a 409 on the sample order shows the draftOrderFailed toast", (await toast.count()) > 0);
    results.check("a 409 on the sample order still completes onboarding and stays on the dashboard",
      backend.calls("POST", "/orders").length === 1 &&
        backend.calls("POST", "/settings/onboarding-complete").length === 1 &&
        page.url().endsWith("/dashboard"), page.url());
  });
};

export const run = async () => {
  const results = new Results("onboarding");
  await scenario(results, "activation", activation);
  await scenario(results, "sample order stock conflict", draftOrderStockConflict);
  await focusIsNotStolen(results);
  await footerStaysVisible(results);
  finishCopyInEveryLocale(results);
  await scenario(results, "revisit", revisitReusesEntities);
  await scenario(results, "in flight", saveIsSingleFlight);
  await scenario(results, "500", failedSaveKeepsInput);
  await scenario(results, "lost response", lostResponseRetriesSameKey);
  await scenario(results, "stock conflict", stockConflictKeepsInput);
  await scenario(results, "skip", failedSkipIsNotSuccess);
  return results;
};
