// Service onboarding and the next month, with the order and its PDFs owned by the mock server.
import { rejects as expectRejection } from "node:assert/strict";
import { BASE_URL, createState, enableBilling, installApiMocks, withPage } from "./support/harness.mjs";
import { makeOrder, paginated, PRODUCTS, RECIPIENTS, subscriptionStatusFor } from "./support/fixtures.mjs";
import { COMPLETE_COMPANY, documentHandlers, listedDocument, payloadOf, VALID_IBAN } from "./support/document-mocks.mjs";
import { Results, waitFor } from "./support/runner.mjs";
import { loadTsModule } from "./support/transpile.mjs";

const desktop = { viewport: { width: 1280, height: 900 } };
const phone = { viewport: { width: 375, height: 720 } };
const id = "b1111111-1111-4111-8111-111111111111";
const copyId = "b2222222-2222-4222-8222-222222222222";
const service = {
  ...PRODUCTS[2],
  kind: "service",
  currency: "UAH",
  quantity: 0,
  purchase_price_cents: 0,
  name: "Hosting",
  sale_price_cents: 8500,
};
const client = { ...RECIPIENTS[0], name: "Monthly client", email: null, phone: null };
const otherClient = { ...client, id: "recipient-2", name: "Other client" };
const makeServiceOrder = (product = service) => {
  const order = makeOrder({ id, recipientName: client.name });
  return {
    ...order,
    currency: "UAH",
    recipient: client,
    total_cents: product.sale_price_cents,
    items: [
      {
        ...order.items[0],
        kind: "service",
        product_name: product.name,
        unit_price_cents: product.sale_price_cents,
        line_total_cents: product.sale_price_cents,
      },
    ],
  };
};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const press = (scope, name) => button(scope, name).click();
const load = (name, stubs) => loadTsModule(new URL("../src/" + name + ".ts", import.meta.url), stubs);

export async function checkHelpers(results) {
  const kind = load("components/products/item-kind");
  const updates = load("components/products/product-update", {
    "./item-kind": kind,
    "../../lib/api": { amountToCents: (value) => Math.round(Number(value) * 100) },
  });
  const { createProductFields, buildProductUpdate } = updates;
  const values = {
    name: " Hosting ", sale_price_cents: "85", purchase_price_cents: "21",
    currency: "UAH", supplier_id: "supplier", quantity: "7",
  };
  const clean = createProductFields(values, "service");
  results.check(
    "services omit stock, cost and supplier even after switching kind",
    JSON.stringify(clean) ===
      JSON.stringify({ name: "Hosting", sale_price_cents: 8500, currency: "UAH", kind: "service" }),
  );
  results.check(
    "editing a service only patches changed public fields",
    JSON.stringify(buildProductUpdate(service, { ...values, name: "Support" }, 0)) === '{"name":"Support"}',
  );
  const goods = createProductFields(values, "goods");
  results.check(
    "goods retain stock, cost, supplier and optimistic concurrency",
    goods.purchase_price_cents === 2100 &&
      goods.quantity === 7 &&
      goods.supplier_id === "supplier" &&
      buildProductUpdate(goods, values, 6).expectedQuantity === 6,
  );
  const retryGoods = buildProductUpdate(goods, values, 7, ["name"]);
  const retryStock = buildProductUpdate(goods, values, 7, ["quantity", "expectedQuantity"]);
  results.check(
    "lost goods edits reassert only touched fields and preserve the original stock check",
    JSON.stringify(retryGoods) === '{"name":"Hosting"}' &&
      JSON.stringify(retryStock) === '{"quantity":7,"expectedQuantity":7}',
  );
  const confirmed = makeServiceOrder();
  const draft = { ...confirmed, status: "draft" };
  const entities = load("components/onboarding/onboarding-entities", {
    axios: { default: { isAxiosError: (error) => !!error.response } },
    "../../lib/ua-requisites": {},
    "../products/product-update": updates,
    "../../lib/idempotency-key": { newIdempotencyKey: () => "fresh" },
  });
  const { ensureDraftOrder, orderCreateBody } = entities;
  await checkUncertainEdits(results, entities, updates);
  await checkDraftRecovery(results, entities, updates, kind);
  await checkStaleReplays(results, entities);
  await checkExternalEdits(results, entities, updates, kind);
  const { modeFromStatus } = load("components/products/useCatalogMode", {
    "../../hooks/useBusinessMode": {},
  });
  results.check(
    "the mode stays unknown without a status; a status without businessMode is goods",
    modeFromStatus(undefined) === undefined &&
      modeFromStatus({ data: undefined }) === undefined &&
      modeFromStatus({ completed: true }) === "goods" &&
      modeFromStatus({ data: { completed: true, businessMode: "service" } }) === "service",
  );
  const body = orderCreateBody(service, client);
  const stored = { key: "lost", body: { ...body, recipientId: "old" }, at: Date.now() };
  const log = [];
  const settle = (previous) =>
    ensureDraftOrder(
      "key",
      previous,
      body,
      async (attempt) => {
        log.push(attempt.key, attempt.body.recipientId);
        return id;
      },
      () => {},
      async (draftId, edits) => log.push(draftId, edits.recipientId),
    );
  await settle(stored);
  await settle({ ...stored, refused: true });
  results.check(
    "replay uncertain drafts before applying edits, discard refused attempts",
    log.join() === ["lost", "old", id, client.id, "fresh", client.id].join() && body.items[0].qty === 1,
  );
}

// The server forgets an Idempotency-Key after 24 h: an older unanswered create is never resent.
async function checkStaleReplays(results, entities) {
  const { ensureDraftOrder, saveEntityStep, orderCreateBody, REPLAY_WINDOW_MS } = entities;
  const body = orderCreateBody(service, client);
  const old = Date.now() - REPLAY_WINDOW_MS - 1;
  for (const [label, at, found] of [
    ["a day-old", old, undefined],
    ["an untimed legacy", undefined, undefined],
    ["a day-old but listed", old, "found"],
  ]) {
    const sent = [], reconciled = [];
    const result = await ensureDraftOrder(
      "stale", { key: "lost", body, at }, body,
      async (attempt) => { sent.push(attempt.key); return "duplicate"; },
      () => {}, async (draftId) => { reconciled.push(draftId); }, undefined,
      async () => found,
    );
    results.check(label + " unanswered draft create is never resent",
      !sent.length && (found
        ? result.id === "found" && !result.stale && reconciled.join() === "found"
        : result.stale === true && !result.id && !reconciled.length));
  }
  const replayed = [];
  await ensureDraftOrder("recent", { key: "lost", body, at: Date.now() - 60_000 }, body,
    async (attempt) => { replayed.push(attempt.key); return id; }, () => {});
  results.check("a recent unanswered draft create still replays its own key", replayed.join() === "lost");
  for (const [label, at] of [["day-old", old], ["recent", Date.now()]]) {
    let step = { pending: { key: "pending", body: {}, at }, status: "ambiguous" };
    const sends = [];
    const outcome = await saveEntityStep(
      { get: () => step, set: (next) => { step = next; } },
      {
        target: "recipient", isSkipped: false, body: () => ({}), update: () => ({}),
        sendCreate: async ({ key }) => { sends.push(key); return client; },
        sendUpdate: async () => client,
      },
    ).then(() => "saved", (error) => error);
    results.check("a " + label + " unanswered client create " + (at === old ? "stops for a check" : "replays"),
      at === old
        ? outcome?.target === "recipient" && !sends.length && step.pending?.key === "pending"
        : outcome === "saved" && sends.join() === "pending" && step.id === client.id);
  }
}

// Documents copy the server's draft, client and seller: outside edits are shown, never overwritten.
async function checkExternalEdits(results, entities, updates, kind) {
  const patches = [];
  const otherIban = "UA903052992990004149123456789";
  let data;
  const server = {
    order: { ...makeServiceOrder(), status: "draft" },
    buyer: client,
    company: { ...COMPLETE_COMPANY, companyName: "Studio" },
  };
  const setup = load("components/onboarding/service-setup", {
    "../../lib/api": {
      ordersApi: {
        getById: async () => ({ data: server.order }),
        update: async (_, patch) => {
          patches.push(patch);
          const [line] = server.order.items;
          server.order = { ...server.order, items: [{
            ...line, product_name: data.product.saved.name, unit_price_cents: patch.items[0].unitPriceCents,
          }] };
          return { data: server.order };
        },
      },
      recipientsApi: { getById: async () => ({ data: server.buyer }) },
      settingsApi: { getCompanyInfo: async () => ({ data: { data: server.company } }) },
    },
    "../../lib/ua-requisites": load("lib/ua-requisites"),
    "../products/create-item": {},
    "../products/product-update": updates,
    "../products/item-kind": kind,
    "./find-draft-order": {},
    "./onboarding-entities": entities,
  });
  const { companyTaxId, companyIban, companyBankName } = COMPLETE_COMPANY;
  data = {
    ...setup.initialService,
    step: 3,
    seller: { ...setup.initialService.seller, companyName: "Studio", companyTaxId, companyIban, companyBankName },
    client: { name: client.name, email: "", phone: "" },
    name: service.name,
    price: "85",
    recipient: { id: client.id, saved: client, status: "saved" },
    product: { id: service.id, saved: service, status: "saved" },
    attempt: { id, key: "k", body: entities.orderCreateBody(service, client), at: Date.now() },
    draftSeen: { key: "k", snaps: [setup.draftSnapshot(server.order)] },
    issuing: { withAct: true },
  };
  const get = () => data;
  const set = (patch) => { data = { ...data, ...patch }; };
  const product = (name, cents) => set({ product: { ...data.product, saved: { ...service, name, sale_price_cents: cents } } });
  results.check("an unchanged draft, client and seller go straight to confirmation",
    (await setup.verifyDraft(id, get, set)) === server.order);
  server.order = { ...server.order, items: [{ ...server.order.items[0], product_name: "Hosting Pro", unit_price_cents: 12000 }] };
  server.buyer = { ...client, email: "billing@example.com" };
  server.company = { ...server.company, companyIban: otherIban };
  await expectRejection(setup.verifyDraft(id, get, set), /changedOutside/);
  results.check("outside edits refresh the review instead of being confirmed or overwritten",
    !patches.length && data.name === "Hosting Pro" && data.price === "120" && data.issuing === null &&
    data.client.email === "billing@example.com" && data.seller.companyIban === otherIban);
  results.check("the next click confirms what the review now shows",
    (await setup.verifyDraft(id, get, set)) === server.order);
  server.order = { ...server.order, items: [{ ...server.order.items[0], product_name: "Edited", unit_price_cents: 5000 }] };
  await expectRejection(setup.syncDraft(server.order, get, set), /changedOutside/);
  results.check("the service step shows an outside draft edit instead of rewriting it",
    !patches.length && data.name === "Edited" && data.price === "50");
  product("Edited", 5000);
  await setup.syncDraft(server.order, get, set);
  product("Edited", 6000);
  await setup.syncDraft(server.order, get, set);
  results.check("the wizard's own later edit still updates its draft once",
    patches.length === 1 && server.order.items[0].unit_price_cents === 6000);
  server.order = { ...server.order, items: [...server.order.items, server.order.items[0]] };
  await expectRejection(setup.verifyDraft(id, get, set), /draftEditedElsewhere/);
  await expectRejection(setup.syncDraft(server.order, get, set), /draftEditedElsewhere/);
  results.check("a draft that no longer fits setup is left for Orders", patches.length === 1);
}

async function checkUncertainEdits(results, entities, updates) {
  const { saveEntityStep, recipientUpdate } = entities;
  for (const [original, edit, revert, expected] of [
    [
      client,
      (saved) => recipientUpdate(saved, { name: "Other", email: "other@example.com", phone: "123" }),
      (saved, fields) => recipientUpdate(saved, { name: client.name, email: "", phone: "" }, fields),
      { name: client.name, email: null, phone: null },
    ],
    [
      service,
      (saved) => updates.serviceUpdate(saved, "Other", "42"),
      (saved, fields) => updates.serviceUpdate(saved, service.name, "85", fields),
      { name: service.name, sale_price_cents: 8500 },
    ],
  ]) {
    let step = { id: original.id, saved: original, status: "saved" };
    const store = { get: () => step, set: (next) => { step = next; } };
    let persisted;
    const submit = (update, sendUpdate) => saveEntityStep(store, { isSkipped: false, update, sendUpdate });
    await expectRejection(submit(edit, async () => {
      persisted = JSON.stringify(step);
      throw Object.assign(new Error("lost"), { response: { status: 500 } });
    }), /lost/);
    for (const [when, snapshot] of [["5xx", step], ["reload during PATCH", JSON.parse(persisted)]]) {
      step = snapshot;
      const attempts = [];
      const save = () => submit(revert, async (_, patch) => {
        attempts.push(patch);
        if (attempts.length === 1) throw Object.assign(new Error("refused"), { response: { status: 422 } });
        return original;
      });
      await expectRejection(save(), /refused/);
      await save();
      await save();
      results.check(
        original.name + " reasserts reverted fields after " + when + " and a refused retry, then stops",
        JSON.stringify(attempts) === JSON.stringify([expected, expected]),
      );
    }
  }
}

async function checkDraftRecovery(results, entities, updates, kind) {
  const server = { buyer: client, product: service, draft: { ...makeServiceOrder(), status: "draft" } };
  const dropped = new Set(["seller", "buyer", "product", "draft"]);
  const commit = (name, patch) => {
    server[name] = { ...server[name], ...patch };
    if (dropped.delete(name)) throw new Error("dropped " + name);
    return { data: server[name] };
  };
  const { initialService, saveSeller, saveClient, saveService } = load("components/onboarding/service-setup", {
    "../../lib/api": {
      settingsApi: {
        updateCompanyInfo: (patch) => commit("seller", patch),
        updateTemplateSettings: () => {},
      },
      recipientsApi: { update: (_, patch) => commit("buyer", patch) },
      productsApi: { update: (_, patch) => commit("product", patch) },
      ordersApi: {
        create: (_, { idempotencyKey }) => {
          results.check("saveService replaces the refusal in the wizard before sending",
            idempotencyKey === "fresh" && data.attempt.key === idempotencyKey && !data.attempt.refused);
          return { data: server.draft };
        },
        getById: () => ({ data: server.draft }),
        update: () => commit("draft", { ...makeServiceOrder(server.product), status: "draft" }),
      },
    },
    "../../lib/ua-requisites": load("lib/ua-requisites"),
    "../products/create-item": {},
    "../products/product-update": updates,
    "../products/item-kind": kind,
    "./find-draft-order": {},
    "./onboarding-entities": entities,
  });
  let data = {
    ...initialService,
    seller: { ...initialService.seller, companyName: "Other", companySwift: "BANKUA2X" },
    client: { ...initialService.client, name: "Other" },
    name: "Support", price: "99",
    recipient: { id: client.id, saved: client, status: "saved" },
    product: { id: service.id, saved: service, status: "saved" },
    attempt: { id, key: "existing", body: entities.orderCreateBody(service, client) },
  };
  const get = () => data;
  const set = (patch) => { data = { ...data, ...patch }; };
  const save = () => saveService(get, set, "session");
  await expectRejection(saveSeller(data), /dropped seller/);
  set({ seller: { ...data.seller, companyName: "Studio", companySwift: "" } });
  await saveSeller(data);
  await expectRejection(saveClient(get, set), /dropped buyer/);
  set({ client: { ...data.client, name: client.name } });
  await saveClient(get, set);
  await expectRejection(save(), /dropped product/);
  set({ name: service.name, price: "85" });
  await save();
  const { seller, buyer, product } = server;
  results.check("seller, cleared SWIFT, buyer and service match the reverted inputs",
    seller.companyName === "Studio" && seller.companySwift === "" && buyer.name === client.name &&
    product.name === service.name && product.sale_price_cents === 8500);
  set({ price: "95" });
  await expectRejection(save(), /dropped draft/);
  set({ price: "85" });
  const restored = await save();
  results.check("a fresh read after a lost order PATCH restores the same draft's frozen price",
    restored.id === id && server.draft.items[0].unit_price_cents === 8500 && !dropped.size);
  set({ attempt: { key: "refused", body: restored.body, refused: true } });
  await saveService(get, set, "refused-session");
  results.check("the replacement id reaches the wizard", data.attempt.id === id && data.attempt.key === "fresh");
}

async function setup(page, options = {}) {
  page.setDefaultTimeout(7500);
  const state = createState(options.orders ?? []);
  state.company = { ...COMPLETE_COMPANY, companySignatoryName: null, companySignatoryPosition: null };
  const seen = {
    creates: [], edits: [], drafts: [], draftKeys: [], confirms: 0, documents: [], completions: [],
    repeats: [], pdfs: [], buyers: [], orderEdits: [], issued: [],
  };
  let product = service;
  let buyer = client;
  const drops = new Set(options.dropWrites);
  let completed = !!options.complete;
  let order = state.orders.find((order) => order.id === id);
  state.handlers.push(
    async (route, { path, method, body, search }, json) => {
      const answer = async (value, status = 200) => {
        await json(route, value, status);
        return true;
      };
      const drop = async () => {
        await route.abort("failed");
        return true;
      };
      if (path === "/settings/onboarding-status") {
        if (options.statusDown) return answer({}, 500);
        return answer({ completed, businessMode: completed ? options.mode ?? "service" : "goods" });
      }
      if (path === "/settings/onboarding-complete") {
        seen.completions.push(JSON.parse(body));
        if (options.failCompletion && seen.completions.length === 1) return answer({}, 500);
        completed = true;
        return answer({ completed });
      }
      if (path === "/billing/config") return answer({ billingEnabled: false });
      if (path === "/subscription/status") {
        if (options.waitPlan) await options.waitPlan;
        return answer({ ...subscriptionStatusFor(options.plan ?? "business"), trial: options.trial ?? null });
      }
      if (options.slowSaves && method === "POST") await new Promise((done) => setTimeout(done, 400));
      if (path === "/settings/company-info" && method === "POST") {
        const patch = JSON.parse(body);
        state.companySaves = [...(state.companySaves ?? []), patch];
        state.company = { ...state.company, ...patch };
        if (patch.companyName === "Other studio" && drops.delete("seller")) return drop();
        return answer({ message: "ok" });
      }
      if (path === "/recipients" && method === "POST") {
        buyer = { ...client, ...JSON.parse(body) };
        return answer(buyer, 201);
      }
      if (path === "/recipients" && method === "GET") return answer(paginated([buyer, otherClient]));
      if (path === "/recipients/" + otherClient.id) return answer(otherClient);
      if (path === "/recipients/" + client.id) {
        if (method === "PATCH") {
          seen.buyers.push(JSON.parse(body));
          buyer = { ...buyer, ...JSON.parse(body) };
          if (drops.delete("buyer")) return drop();
        }
        return answer(buyer);
      }
      if (path === "/products" && method === "GET") {
        const kind = new URLSearchParams(search).get("kind");
        if (kind === "service") seen.filtered = true;
        seen.kinds = [...(seen.kinds ?? []), kind];
        return answer(paginated(kind === "goods" ? [PRODUCTS[0]] : [product]));
      }
      if (path === "/products" && method === "POST") {
        seen.creates.push(JSON.parse(body));
        product = { ...product, ...JSON.parse(body) };
        return answer(product, 201);
      }
      if (path === "/products/" + product.id) {
        if (options.deleted) return answer({}, 404);
        if (method === "PATCH") {
          seen.edits.push(JSON.parse(body));
          product = { ...product, ...JSON.parse(body) };
          if (drops.delete("product")) return drop();
        }
        return answer(product);
      }
      if (path === "/orders" && method === "POST") {
        const key = route.request().headers()["idempotency-key"];
        seen.draftKeys.push(key);
        if (options.holdReplacement && seen.draftKeys.length === 1) return answer({}, 422);
        if (seen.draftKeys.slice(0, -1).includes(key)) return answer(order, 201);
        const lost = options.dropDraftPost && seen.draftKeys.length === 1;
        if (lost && !options.commitDraft) return drop();
        seen.drafts.push(JSON.parse(body));
        order = { ...makeServiceOrder(product), status: "draft" };
        if (lost) return drop();
        if (options.holdReplacement && seen.draftKeys.length === 2) await options.holdReplacement;
        return answer(order, 201);
      }
      if (path === "/orders" && method === "GET" && options.listDrafts)
        return answer(paginated(order ? [order] : []));
      if (path === "/orders/" + id && method === "PATCH") {
        seen.reconciled = JSON.parse(body);
        seen.orderEdits.push(seen.reconciled);
        const recipient_id = seen.reconciled.recipientId ?? order.recipient_id;
        order = { ...makeServiceOrder(product), status: "draft", recipient_id };
        if (drops.delete("draft")) return drop();
        return answer(order);
      }
      if (path === "/orders/" + id + "/confirm") {
        seen.confirms++;
        order = { ...order, status: "confirmed" };
        if (options.dropConfirm) return drop();
        return answer({ ...order, recipient: buyer });
      }
      if (path === "/orders/" + id + "/repeat") {
        seen.repeats.push(JSON.parse(body));
        order = { ...makeServiceOrder(), id: copyId };
        return answer({ order, actPeriod: {}, contractRef: "C1" }, 201);
      }
      if (order && path === "/orders/" + order.id && method === "GET") {
        if (order.status === "draft") await options.holdDraft;
        if (order.receipts.some((doc) => doc.status === "processing") && seen.polled)
          order = { ...order, receipts: order.receipts.map((doc) => ({ ...doc, status: "generated" })) };
        if (order.receipts.length) seen.polled = true;
        return answer({ ...order, recipient: order.recipient_id === buyer.id ? buyer : otherClient });
      }
      if (order && path === "/receipts/orders/" + order.id + "/documents") {
        const payload = payloadOf(body);
        seen.documents.push(payload);
        seen.issued.push({ buyer, seller: state.company, product, line: order.items[0] });
        const type = payload.type;
        if (type === "invoice") await options.holdInvoice;
        if (type === "act" && options.lockAct) return answer({ errorCode: "DOCUMENT_TYPE_PLAN_RESTRICTED" }, 402);
        const firstAct = type === "act" && seen.documents.filter((doc) => doc.type === type).length === 1;
        if (firstAct && options.rejectAct) return answer({ message: "Act refused" }, 422);
        const status = firstAct && options.failAct ? "failed" : options.async ? "processing" : "generated";
        const doc = listedDocument(type, type, status, { id: order.id });
        state.receipts[type] = doc;
        order = { ...order, receipts: [...order.receipts.filter((row) => row.id !== type), doc] };
        return answer(doc, 202);
      }
      if (path.endsWith("/pdf")) {
        seen.pdfs.push(path);
        await route.fulfill({ contentType: "application/pdf", body: "%PDF-1.4\n%%EOF" });
        return true;
      }
      return false;
    },
    ...documentHandlers(state),
  );
  await installApiMocks(page, state);
  // Someone edits the draft or the client in another tab while setup is open or dismissed.
  const external = ({ line, buyer: patch }) => {
    if (line) order = { ...order, items: [{ ...order.items[0], ...line }] };
    if (patch) buyer = { ...buyer, ...patch };
  };
  return { seen, state, external };
}

async function fillService(page) {
  await page.goto(BASE_URL + "/dashboard");
  const dialog = page.getByRole("dialog");
  await press(dialog, "Services");
  for (const [label, value] of [
    ["Company Name", "Studio"],
    ["EDRPOU / RNOKPP", "12345678"],
    ["IBAN", VALID_IBAN],
    ["Bank name", "Bank"],
    ["SWIFT / BIC", "BANKUA2X"],
  ])
    await dialog.getByLabel(label, { exact: true }).fill(value);
  await press(dialog, "Continue");
  await dialog.getByLabel("Name", { exact: true }).fill(client.name);
  await press(dialog, "Continue");
  await dialog.getByLabel("Service name").fill(service.name);
  await dialog.getByLabel("Sale Price (UAH)").fill("85");
  return dialog;
}

async function review(page) {
  const dialog = await fillService(page);
  await press(dialog, "Continue");
  await page.getByRole("dialog", { name: "Review documents" }).waitFor();
  return dialog;
}

const both = "Confirm and create invoice and act";
async function sign(dialog) {
  await dialog.getByLabel("Signatory name").fill("Olena Ivanenko");
  await dialog.getByLabel("Signatory position").fill("Director");
  await dialog.getByLabel("Period start").fill("2026-03-01");
  await dialog.getByLabel("Period end").fill("2026-03-31");
  await dialog.getByLabel("Contract", { exact: true }).fill("C1");
}

async function checkRevertedEdits(results) {
  await withPage(desktop, async (page) => {
    const { seen } = await setup(page, {
      plan: "free",
      dropWrites: ["seller", "buyer", "product", "draft"],
    });
    const dialog = await review(page);
    const next = () => press(dialog, "Continue");
    const loseResponse = async (label) => {
      await next();
      const notice = dialog.getByTestId("onboarding-notice");
      await notice.waitFor();
      results.check(label + " failure focuses the save notice", await notice.evaluate((el) => el === document.activeElement));
    };
    const fill = (name, value) => dialog.getByLabel(name, { exact: true }).fill(value);
    for (let i = 0; i < 3; i++) await press(dialog, "Back");
    await fill("Company Name", "Other studio");
    await fill("SWIFT / BIC", "OTHRUA2X");
    await loseResponse("seller");
    await fill("Company Name", "Studio");
    await fill("SWIFT / BIC", "BANKUA2X");
    await next();
    await fill("Name", otherClient.name);
    await fill("Email", "other@example.com");
    await loseResponse("buyer");
    await page.reload();
    await fill("Name", client.name);
    await fill("Email", "");
    await next();
    await fill("Service name", "Support");
    await fill("Sale Price (UAH)", "100");
    await loseResponse("service");
    await fill("Service name", service.name);
    await fill("Sale Price (UAH)", "85");
    await next();
    await button(dialog, "Confirm and create invoice").waitFor();
    results.check("reverting the service reasserts both fields after the lost PATCH",
      seen.edits[1]?.name === service.name && seen.edits[1]?.sale_price_cents === 8500);
    await press(dialog, "Back");
    await fill("Sale Price (UAH)", "99");
    await loseResponse("draft");
    await fill("Sale Price (UAH)", "85");
    await next();
    await dialog.getByText("Studio → " + client.name).waitFor();
    await press(dialog, "Confirm and create invoice");
    await button(dialog, "Download").waitFor();
    const [{ seller, buyer, product, line }] = seen.issued;
    results.check("invoice uses the reviewed buyer after a dropped PATCH, reload and revert",
      seen.buyers.length === 2 && buyer.name === client.name && buyer.email === null);
    results.check("reverted seller and SWIFT reach the invoice after a dropped save",
      seller.companyName === "Studio" && seller.companySwift === "BANKUA2X");
    results.check("reverted service name and price match both catalog and frozen line",
      product.name === service.name && product.sale_price_cents === 8500 &&
      line.product_name === service.name && line.unit_price_cents === 8500);
    results.check("a lost draft update is reconciled on the same draft before one confirmation",
      seen.orderEdits.map((body) => body.items[0].unitPriceCents).join() === "9900,8500" &&
      seen.drafts.length === 1 && seen.confirms === 1 && seen.issued.length === 1);
  });
}

// The draft create went unanswered more than a day ago: the server may have forgotten its key.
async function checkStaleDraft(results) {
  for (const committed of [false, true]) await withPage(desktop, async (page) => {
    const { seen } = await setup(page, { dropDraftPost: true, commitDraft: committed, listDrafts: true });
    const dialog = await fillService(page);
    await press(dialog, "Continue");
    await dialog.getByTestId("onboarding-notice").waitFor();
    await page.evaluate(() => {
      for (const key of Object.keys(sessionStorage).filter((k) => k.startsWith("rm.onboarding.service."))) {
        const value = JSON.parse(sessionStorage.getItem(key));
        const attempt = key.endsWith(".order") ? value : value.attempt;
        attempt.at = Date.now() - 21 * 3600 * 1000;
        sessionStorage.setItem(key, JSON.stringify(value));
      }
    });
    await page.reload();
    await press(dialog, "Continue");
    if (committed) {
      await button(dialog, both).waitFor();
      results.check("a day-old lost create adopts its single listed draft without resending",
        seen.draftKeys.length === 1 && seen.drafts.length === 1);
      return;
    }
    const notice = dialog.getByTestId("stale-create-notice");
    await notice.waitFor();
    results.check("a day-old lost create is not resent and points to Orders",
      seen.draftKeys.length === 1 && (await notice.getByRole("link").getAttribute("href")) === "/orders");
    await press(notice, "Start new");
    await press(dialog, "Continue");
    await button(dialog, both).waitFor();
    results.check("only the explicit start sends a new create with a new key",
      seen.draftKeys.length === 2 && seen.draftKeys[0] !== seen.draftKeys[1] && seen.drafts.length === 1);
  });
}

async function checkOutsideEdits(results) {
  await withPage(desktop, async (page) => {
    const { seen, state, external } = await setup(page);
    const dialog = await review(page);
    await sign(dialog);
    external({ line: { product_name: "Hosting Pro", unit_price_cents: 12000 }, buyer: { email: "billing@example.com" } });
    state.company = { ...state.company, companyBankName: "Other Bank" };
    await press(dialog, both);
    await dialog.getByTestId("onboarding-notice").waitFor();
    await dialog.getByText(/Hosting Pro/).waitFor();
    const text = await dialog.innerText();
    results.check("outside edits stop before confirmation and the review shows the server values",
      !seen.confirms && !seen.orderEdits.length && !seen.documents.length &&
      text.includes("billing@example.com") && text.includes("Other Bank"));
    await press(dialog, both);
    await waitFor(() => seen.documents.length === 2);
    const [{ line, buyer, seller }] = seen.issued;
    results.check("the next click issues exactly what the review showed, on the same draft",
      seen.confirms === 1 && seen.drafts.length === 1 && !seen.orderEdits.length &&
      line.product_name === "Hosting Pro" && line.unit_price_cents === 12000 &&
      buyer.email === "billing@example.com" && seller.companyBankName === "Other Bank");
  });
}

async function checkModeFailure(results) {
  await withPage(desktop, async (page) => {
    const options = {
      complete: true,
      statusDown: true,
      orders: [makeOrder({ id: copyId, recipientName: "Goods client" }), makeServiceOrder()],
    };
    const { state } = await setup(page, options);
    const statusCalls = () => state.requests.filter((r) => r === "GET /settings/onboarding-status").length;
    await page.goto(BASE_URL + "/orders");
    // The shared status query does not retry (retry: false): one failed load is the whole answer.
    await waitFor(() => statusCalls() >= 1);
    await page.waitForTimeout(500);
    results.check("a failed mode load offers no goods repeat to a service account",
      !(await page.getByTestId("repeat-last-month").count()));
    const createOrder = page.getByRole("button", { name: /create order/i }).first();
    if (await createOrder.count()) {
      await createOrder.click();
      const form = page.getByRole("dialog");
      for (const picker of await form.locator('input[role="combobox"]').all()) await picker.click();
      await page.waitForTimeout(500);
      await form.getByRole("button", { name: "Close", exact: true }).click();
    }
    results.check("a failed mode load requests no goods for the order product picker",
      !state.requests.some((r) => r.startsWith("GET /products")), state.requests.join(", "));
    await page.goto(BASE_URL + "/products");
    const alert = page.getByRole("alert").filter({ hasText: "Could not load your catalog settings." });
    await alert.waitFor();
    options.statusDown = false;
    await press(alert, "Retry");
    await button(page, "Create service").waitFor();
    results.check("retrying the mode load opens the service catalog", !(await alert.count()));
  });
}

// One failed status read must not leave the order form on an endless "Loading..." with Save
// disabled, for goods accounts as much as service ones; no goods are listed until it is known.
async function checkOrderFormModeFailure(results, mode) {
  await withPage(desktop, async (page) => {
    const options = { complete: true, statusDown: true, mode };
    const { state, seen } = await setup(page, options);
    await page.goto(BASE_URL + "/orders?create=1");
    const form = page.getByRole("dialog");
    const alert = form.getByTestId("order-mode-alert");
    await alert.waitFor();
    const picker = form.locator('input[role="combobox"]').last();
    await picker.click();
    const listbox = page.getByRole("listbox");
    await listbox.getByRole("alert").waitFor();
    const heading = await form.locator("section label").allInnerTexts();
    results.check(mode + " account: a failed mode load shows the alert + Retry in the order form, not endless loading",
      (await alert.innerText()).includes("Could not load your catalog settings.") &&
        (await button(alert, "Retry").isEnabled()) &&
        !(await listbox.getByText("Loading...").count()) &&
        heading.includes("Items") && !heading.includes("Products") && !heading.includes("Services") &&
        !state.requests.some((r) => r.startsWith("GET /products")),
      JSON.stringify({ heading, requests: state.requests.filter((r) => r.includes("/products")) }));
    await page.keyboard.press("Escape");
    options.statusDown = false;
    await press(alert, "Retry");
    await alert.waitFor({ state: "detached" });
    await form.getByText("Select recipient", { exact: true }).click();
    await form.getByRole("listbox").getByRole("option").first().click();
    await picker.click();
    const name = mode === "goods" ? PRODUCTS[0].name : service.name;
    await page.getByRole("listbox").getByRole("option", { name: new RegExp(name.slice(0, 12)) }).first().click();
    const save = button(form, "Create Order");
    await waitFor(() => save.isEnabled(), { label: "Save enabled after recovery" });
    results.check(mode + " account: Retry loads ?kind=" + mode + " and enables Save",
      seen.kinds.length > 0 && seen.kinds.every((kind) => kind === mode) && (await save.isEnabled()),
      JSON.stringify(seen.kinds));
  });
}

// Each saved step re-renders the form while it is still busy; focus must not fall to <body>.
async function checkWizardStepFocus(results) {
  await withPage(desktop, async (page) => {
    // Real saves take a while: the step changes while the form is still busy.
    await setup(page, { slowSaves: true });
    await page.goto(BASE_URL + "/dashboard");
    const dialog = page.getByRole("dialog");
    await press(dialog, "Services");
    for (const [label, value] of [
      ["Company Name", "Studio"],
      ["EDRPOU / RNOKPP", "12345678"],
      ["IBAN", VALID_IBAN],
      ["Bank name", "Bank"],
    ])
      await dialog.getByLabel(label, { exact: true }).fill(value);
    const where = () => page.evaluate(() => {
      const el = document.activeElement;
      return { inDialog: !!el?.closest('[role="dialog"]'), id: el?.id ?? "", tag: el?.tagName ?? "" };
    });
    // Sample while the save runs: focus must stay in the dialog, then reach the new step.
    const landed = async (field, samples) => {
      for (;;) {
        const now = await where();
        samples.push(now);
        if (now.id && now.id === (await field.evaluate((el) => el.id).catch(() => null))) return now;
        if (samples.length > 60) return now;
        await page.waitForTimeout(50);
      }
    };
    const toClient = [], toService = [];
    await press(dialog, "Continue");
    const client = await landed(dialog.locator("#service-client-name"), toClient);
    await dialog.locator("#service-client-name").fill("Monthly client");
    await press(dialog, "Continue");
    const serviceFocus = await landed(dialog.getByLabel("Service name"), toService);
    results.check("seller -> client and client -> service keep focus in the dialog and land on the first field",
      [...toClient, ...toService].every((sample) => sample.inDialog) &&
        client.tag === "INPUT" && serviceFocus.tag === "INPUT" && toClient.length > 1 && toService.length > 1,
      JSON.stringify({ toClient, toService }));
  });
}

// The wizard form is noValidate: empty fields get translated inline errors, not browser tooltips.
async function checkInlineErrors(results) {
  await withPage(desktop, async (page) => {
    const { state } = await setup(page);
    // After the harness script, which pins English.
    await page.addInitScript(() => localStorage.setItem("i18nextLng", "uk"));
    await page.goto(BASE_URL + "/dashboard");
    const dialog = page.getByRole("dialog");
    await press(dialog, "Послуги");
    const required = "Заповніть обов'язкове поле";
    const company = dialog.getByLabel("Назва компанії", { exact: true });
    await company.waitFor();
    await press(dialog, "Продовжити");
    const error = dialog.locator("#companyName-error");
    await error.waitFor();
    const focused = (field) => field.evaluate((el) => el === document.activeElement);
    // Focus moves a frame after the errors render.
    await waitFor(() => focused(company), { label: "focus on the first empty field" });
    results.check("an empty seller field shows the uk inline error with aria-invalid and focus",
      (await error.innerText()) === required &&
        (await company.getAttribute("aria-invalid")) === "true" &&
        (await company.getAttribute("aria-describedby")) === "companyName-error" &&
        (await dialog.locator("#companyBankName-error").innerText()) === required &&
        (await focused(company)) &&
        (await company.evaluate((el) => el.form.noValidate)) &&
        !(state.companySaves ?? []).length);
    await company.fill("Studio");
    await error.waitFor({ state: "detached" });
    for (const [label, value] of [["ЄДРПОУ / РНОКПП", "12345678"], ["IBAN", VALID_IBAN], ["Назва банку", "Bank"]])
      await dialog.getByLabel(label, { exact: true }).fill(value);
    await press(dialog, "Продовжити");
    const client = dialog.locator("#service-client-name");
    await client.waitFor();
    await press(dialog, "Продовжити");
    await dialog.locator("#service-client-name-error").waitFor();
    await waitFor(() => focused(client), { label: "focus on the empty client name" });
    results.check("an empty client name is flagged inline and focused, nothing is saved",
      (await client.getAttribute("aria-invalid")) === "true" && (await focused(client)) &&
        !state.requests.includes("POST /recipients"));
  });
}

async function checkMidIssueRefresh(results, page, stage) {
  const write = deferred(), refresh = deferred();
  const options = { [stage]: write.promise };
  const { seen } = await setup(page, options);
  const dialog = await review(page);
  await sign(dialog);
  const draft = stage === "holdDraft";
  const path = draft ? "/orders/" + id : "/receipts/orders/" + id + "/documents";
  const request = page.waitForRequest("**" + path);
  await press(dialog, both);
  await request;
  options.waitPlan = refresh.promise;
  options.plan = "free";
  const pending = page.waitForRequest("**/subscription/status");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await pending;
  const response = page.waitForResponse("**" + path);
  write.resolve();
  await response;
  const premature = await page.waitForRequest(req => req.method() === "POST" &&
    /\/(confirm|documents)$/.test(req.url()), { timeout: 350 }).then(() => true, () => false);
  results.check(stage + " pauses issuance until refreshed entitlements arrive",
    !premature && seen.confirms === Number(!draft) && seen.documents.length === Number(!draft));
  refresh.resolve();
  await dialog.getByTestId("repeat-locked-act").waitFor();
  await button(dialog, "Download").waitFor();
  results.check(stage + " resumes on Free with one invoice and no act request",
    seen.confirms === 1 && seen.documents.map(doc => doc.type).join() === "invoice");
}

export async function run() {
  const results = new Results("service documents");
  await checkHelpers(results);
  for (const stage of ["holdDraft", "holdInvoice"])
    await withPage(desktop, page => checkMidIssueRefresh(results, page, stage));
  await withPage(desktop, async page => {
    const { seen } = await setup(page, { lockAct: true });
    const dialog = await review(page);
    await sign(dialog);
    await press(dialog, both);
    await dialog.getByTestId("repeat-locked-act").waitFor();
    results.check("an act 402 shows a lock instead of an unfulfillable retry",
      seen.documents.length === 2 && !(await dialog.getByRole("alert").count()) &&
      await button(dialog, "Get started").isVisible());
  });
  await withPage(desktop, async page => {
    const { promise, resolve } = deferred();
    const { seen } = await setup(page, { holdReplacement: promise });
    const dialog = await fillService(page);
    await press(dialog, "Continue");
    await dialog.getByTestId("onboarding-notice").waitFor();
    await press(dialog, "Continue");
    await waitFor(() => seen.draftKeys.length === 2);
    const persisted = await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find(k => k.startsWith("rm.onboarding.service.") && !k.endsWith(".order"));
      return JSON.parse(sessionStorage.getItem(key)).attempt;
    });
    results.check("replacement key is in the wizard session before the order response",
      persisted?.key === seen.draftKeys[1] && !persisted.refused);
    await page.reload();
    resolve();
    await dialog.getByLabel("Sale Price (UAH)").fill("90");
    await press(dialog, "Continue");
    await button(dialog, both).waitFor();
    const [refused, pending, replay] = seen.draftKeys;
    results.check("reload after refused then committed POST replays only the replacement and reconciles edits",
      refused !== pending && pending === replay && seen.drafts.length === 1 &&
      seen.reconciled?.items[0].unitPriceCents === 9000);
  });
  await checkRevertedEdits(results);
  await checkStaleDraft(results);
  await checkOutsideEdits(results);
  await checkModeFailure(results);
  for (const mode of ["goods", "service"]) await checkOrderFormModeFailure(results, mode);
  await checkInlineErrors(results);
  await checkWizardStepFocus(results);
  await withPage(phone, async (page) => {
    const { seen, state } = await setup(page, { dropConfirm: true, async: true, failCompletion: true });
    const dialog = await review(page);
    await press(dialog, "Back");
    await dialog.getByLabel("Sale Price (UAH)").fill("90");
    await press(dialog, "Continue");
    await sign(dialog);
    await press(dialog, "Close");
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await button(dialog, both).evaluate((element) => {
      element.click();
      element.click();
    });
    await waitFor(() => seen.documents.length === 2);
    await page.reload();
    for (const type of ["invoice", "act"]) {
      const download = page.waitForEvent("download");
      await press(dialog.locator(`[data-document-type="${type}"]`), "Download");
      await download;
    }
    results.check(
      "Back edits the original draft, dismissal, reload and a dropped confirm do not duplicate it",
      seen.drafts.length === 1 &&
        seen.drafts[0].items[0].qty === 1 &&
        seen.confirms === 1 &&
        seen.reconciled?.items[0].unitPriceCents === 9000 &&
        seen.creates.length === 1,
    );
    results.check(
      "both PDFs download, with period, contract and Standard template",
      seen.pdfs.length === 2 &&
        seen.documents.map((doc) => doc.type).join() === "invoice,act" &&
        seen.documents.every((doc) => doc.overrides.templateId === "standard") &&
        seen.documents[1].details.contractRef === "C1" &&
        seen.documents[1].details.period.to === "2026-03-31" &&
        state.companySaves[0].companySwift === "BANKUA2X",
    );
    await press(dialog, "Get started");
    await dialog.getByRole("alert").waitFor();
    await press(dialog, "Retry");
    await waitFor(() => seen.completions.length === 2);
    results.check(
      "retrying completion only sends the chosen mode",
      seen.completions.every((body) => body.businessMode === "service") &&
        seen.documents.length === 2 &&
        seen.confirms === 1,
    );
  });

  for (const viewport of [phone, desktop]) await withPage(viewport, async (page) => {
    const { promise: waitPlan, resolve: release } = deferred();
    const { seen, state } = await setup(page, {
      plan: "free", trial: { status: "available" }, waitPlan: viewport === desktop ? waitPlan : undefined,
    });
    const dialog = await review(page);
    if (viewport === desktop) results.check(
      "no confirm action while entitlements are unknown",
      !(await button(dialog, both).count()) && !seen.confirms,
    );
    release();
    const lock = dialog.getByTestId("repeat-locked-act");
    await lock.waitFor();
    const width = viewport.viewport.width;
    const primary = button(dialog, "Confirm and create invoice");
    await primary.and(dialog.locator(":enabled")).waitFor();
    results.check(width + "px Free review focuses the invoice action",
      await primary.evaluate((el) => el === document.activeElement));
    results.check(
      "Free locks the act and hides signatory fields",
      !(await dialog.getByLabel("Signatory name").count()) &&
        (await lock.getByRole("link").getAttribute("href")) === "/settings?tab=subscription",
    );
    await lock.getByRole("link").click();
    await page.waitForURL("**/settings?tab=subscription");
    await page.getByRole("tab", { name: "Subscription" }).waitFor();
    await page.goBack();
    await page.waitForURL("**/dashboard");
    await primary.waitFor();
    results.check(width + "px browser Back restores review without restarting setup",
      (await dialog.innerText()).includes(client.name) && seen.drafts.length === 1 && !seen.confirms);
    await primary.press("Enter");
    await button(dialog, "Download").waitFor();
    results.check(width + "px issued documents retain keyboard focus",
      await dialog.evaluate((el) => el.querySelector('[role="region"]') === document.activeElement));
    await press(dialog, "Download");
    results.check(
      "Free resumes the same draft after subscription and only issues an invoice",
      seen.drafts.length === 1 &&
        seen.documents.length === 1 &&
        seen.documents[0].type === "invoice" &&
        !state.requests.includes("POST /subscription/trial"),
    );
  });

  await withPage(desktop, async (page) => {
    await enableBilling(page); // Exercise the runtime capability check even on a billing-off build.
    const { seen } = await setup(page, { plan: "free", trial: { status: "unavailable" } });
    const dialog = await review(page);
    const lock = dialog.getByTestId("repeat-locked-act");
    await lock.waitFor();
    results.check(
      "Free with no trial or checkout explains the lock without offering an upgrade",
      (await lock.innerText()).includes("Act of Completed Work is not in your plan") &&
        !(await lock.locator("a, button").count()) &&
        (await button(dialog, "Confirm and create invoice").isEnabled()),
    );
    const gate = deferred();
    let upgraded = false;
    await page.route("**/subscription/status", async route => {
      await gate.promise;
      await route.fulfill(upgraded ? { json: subscriptionStatusFor("business") } : { status: 503, json: {} });
    });
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    const invoice = button(dialog, "Confirm and create invoice");
    results.check("refresh blocks cached Free before deciding which documents to issue",
      await invoice.waitFor({ state: "hidden", timeout: 1500 }).then(() => true, () => false));
    gate.resolve();
    await dialog.getByRole("alert").getByRole("button", { name: "Retry" }).waitFor();
    upgraded = true;
    await press(dialog, "Retry");
    await button(dialog, both).waitFor();
    results.check("retry after failed refresh restores the paid review on the original draft",
      seen.drafts.length === 1 && !seen.confirms && await dialog.getByLabel("Signatory name").isVisible());
  });

  for (const mode of ["failAct", "rejectAct"]) {
    await withPage(desktop, async (page) => {
      const { seen } = await setup(page, { [mode]: true });
      const dialog = await review(page);
      await sign(dialog);
      await press(dialog, both);
      const act = dialog.locator('[data-document-type="act"]');
      await act.getByRole("button", { name: mode === "failAct" ? "Retry" : /Create/ }).click();
      await button(act, "Download").waitFor();
      results.check(mode + " keeps focus in documents after retry",
        await dialog.evaluate((el) => el.querySelector('[role="region"]') === document.activeElement));
      results.check(
        mode + " recovers individually without another invoice or confirmation",
        seen.confirms === 1 && seen.documents.map((doc) => doc.type).join() === "invoice,act,act",
      );
    });
  }

  await withPage(desktop, async (page) => {
    const { seen } = await setup(page, { complete: true, dropWrites: ["product"] });
    await page.goto(BASE_URL + "/products");
    await press(page, "Create service");
    const dialog = page.getByRole("dialog");
    results.check(
      "service defaults have no stock, cost or supplier",
      seen.filtered && !/quantity|purchase|supplier|stock/i.test(await dialog.innerText()),
    );
    await dialog.getByLabel("Service name").fill("Design");
    await dialog.getByLabel("Sale Price", { exact: true }).fill("79");
    await press(dialog, "Create");
    await page.getByText("Design", { exact: true }).first().waitFor();
    results.check(
      "service create sends only name, price, UAH and kind",
      seen.creates[0].kind === "service" &&
        Object.keys(seen.creates[0]).sort().join() === "currency,kind,name,sale_price_cents",
    );
    await page.getByText("Design", { exact: true }).first().click();
    await press(page.getByRole("dialog"), "More actions");
    await press(page.getByRole("dialog"), "Edit");
    await dialog.getByLabel("Service name").fill("Design work");
    await press(dialog, "Save");
    await dialog.getByText(/Network error/).waitFor();
    await dialog.getByLabel("Service name").fill("Design");
    await press(dialog, "Save");
    await dialog.waitFor({ state: "hidden" });
    results.check(
      "reverting a lost catalog edit resends only the service name",
      JSON.stringify(seen.edits) === '[{"name":"Design work"},{"name":"Design"}]',
    );
  });

  await withPage(desktop, async (page) => {
    const { seen } = await setup(page, {
      complete: true,
      orders: [{ ...makeServiceOrder(), status: "draft" }],
      dropWrites: ["draft"],
    });
    await page.goto(BASE_URL + "/orders");
    await button(page, "More actions").first().click();
    await page.getByRole("menuitem", { name: /edit/i }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Order" });
    for (const recipient of [otherClient, client]) {
      await dialog.getByRole("combobox").first().click();
      await dialog.getByRole("option", { name: recipient.name }).click();
      await press(dialog, "Save");
      if (recipient === otherClient) await dialog.getByRole("alert").waitFor();
    }
    await dialog.waitFor({ state: "hidden" });
    results.check(
      "reverting a lost draft recipient change restores the original buyer",
      seen.orderEdits.map((patch) => patch.recipientId).join() === [otherClient.id, client.id].join(),
    );
  });

  for (const deleted of [false, true]) {
    await withPage(desktop, async (page) => {
      const { seen } = await setup(page, {
        complete: true,
        deleted,
        orders: [makeOrder({ id: copyId, recipientName: "Goods client" }), makeServiceOrder()],
      });
      await page.goto(BASE_URL + "/orders");
      await page.getByTestId("repeat-last-month").click();
      const dialog = page.getByTestId("repeat-order-dialog");
      await dialog.getByText(service.name, { exact: true }).waitFor();
      if (deleted) {
        await dialog.getByText("This service was deleted").waitFor();
        results.check(
          "deleted services block repeat",
          (await button(dialog, "Repeat").getAttribute("aria-disabled")) === "true",
        );
        return;
      }
      await press(dialog, "Repeat");
      await waitFor(() => seen.documents.length === 2);
      results.check(
        "repeat chooses a service order with zero stock and no top-up",
        seen.repeats.length === 1 && seen.repeats[0].topUpShortfall === false,
      );
    });
  }
  return results;
}
