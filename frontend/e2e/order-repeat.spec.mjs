// "Repeat for a month" (POST /orders/:id/repeat), with a mocked API:
//  - the row's Repeat opens a dialog with the lines, prices and stock; one "Repeat" sends the
//    repeat with an Idempotency-Key, then issues the invoice and the act (period = previous month)
//    for the new order, and opens that order;
//  - a stock shortfall offers a pre-checked "add M and repeat" (sent as topUpShortfall); unticked,
//    the repeat is blocked;
//  - on a plan without acts, the act row is locked and no act is requested; its link promises the
//    trial only when the status says one is available, otherwise it offers Start only with checkout;
//  - a refused act (422) still lands on the new order and says what failed;
//  - "Repeat last month" picks the newest order that is not cancelled;
//  - node-only: the previous-month period and the shortfall sums of `repeat-order.ts`.

import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { documentHandlers, listedDocument } from "./support/document-mocks.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_URL, createState, enableBilling, installApiMocks, withPage } from "./support/harness.mjs";
import { Results, waitFor } from "./support/runner.mjs";
import { PRODUCTS, makeOrder, subscriptionStatusFor } from "./support/fixtures.mjs";
import { loadTsModule } from "./support/transpile.mjs";

const VIEWPORT = { viewport: { width: 1280, height: 900 } };
const SOURCE_ID = "a1a1a1a1-0000-4000-8000-000000000001";
const CANCELLED_ID = "a1a1a1a1-0000-4000-8000-000000000002";
const NEW_ID = "b2b2b2b2-0000-4000-8000-000000000003";
const STOCKED = PRODUCTS[2];

const helpers = loadTsModule(
  resolve(dirname(fileURLToPath(import.meta.url)), "../src/components/orders/repeat-order.ts"),
);

const sourceOrder = makeOrder({ id: SOURCE_ID, recipientName: "Monthly Client", orderNumber: 7 });
const cancelledOrder = {
  ...makeOrder({ id: CANCELLED_ID, recipientName: "Gone Client", orderNumber: 9 }),
  status: "cancelled",
};
const newOrder = { ...sourceOrder, id: NEW_ID, order_number: 10, items: [] };

const isAct = (body) => body.includes('"type":"act"');
const isInvoice = (body) => body.includes('"type":"invoice"');

const REPEAT_RESPONSE = {
  order: newOrder,
  contractRef: "Contract 12",
  actPeriod: { from: "2026-01-01", to: "2026-01-31" },
};
const REQUISITES_MISSING = {
  error: "Requisites missing",
  errorCode: "DOCUMENT_REQUISITES_MISSING",
  fields: ["seller.taxId"],
};

/** Mocks for one run; `stock`, `plan` and `trial` shape the scenario, `seen` records what the app sent. */
const setup = async (
  page,
  {
    stock = STOCKED.quantity,
    plan = "business",
    trial = null,
    billing = false,
    failAct = false,
    orders = [sourceOrder],
  } = {},
) => {
  const seen = { repeats: [], documents: [] };
  if (billing) await enableBilling(page);
  const state = createState(orders);
  state.handlers.push(async (route, request, json) => {
    const answer = async (body, status = 200) => {
      await json(route, body, status);
      return true;
    };
    const { path, method } = request;
    if (path === "/settings/onboarding-status") return answer({ completed: true, businessMode: "goods" });
    if (path === "/billing/config") return answer({ billingEnabled: billing });
    if (path === "/subscription/status") return answer({ ...subscriptionStatusFor(plan), trial });
    if (path === `/products/${STOCKED.id}` && method === "GET")
      return answer({ ...STOCKED, quantity: stock });
    if (path === "/receipts/retention") return answer({ limit: null, count: 0, replaces: null });
    if (path === `/orders/${SOURCE_ID}/repeat` && method === "POST") {
      seen.repeats.push({
        body: JSON.parse(request.body),
        key: route.request().headers()["idempotency-key"],
      });
      return answer(REPEAT_RESPONSE, 201);
    }
    if (path === `/orders/${NEW_ID}` && method === "GET") return answer(newOrder);
    if (path === `/receipts/orders/${NEW_ID}/documents` && method === "POST") {
      seen.documents.push(request.body);
      if (failAct && isAct(request.body)) return answer(REQUISITES_MISSING, 422);
      return answer({ id: `doc-${seen.documents.length}`, status: "processing" }, 202);
    }
    return false;
  });
  state.handlers.push(...documentHandlers({ designId: "thermal" }));
  await installApiMocks(page, state);
  return { seen, state };
};

const openRepeatFromRow = async (page) => {
  await page.goto(`${BASE_URL}/orders`);
  await page.getByRole("button", { name: "Repeat", exact: true }).first().click();
  const dialog = page.getByTestId("repeat-order-dialog");
  await dialog.waitFor();
  return dialog;
};

// Observe the same subscription cache as the dashboard, including background
// failures where React Query retains old data. No browser timing assumptions.
async function checkPlanRefresh(results, load) {
  const key = ["subscription", "status"];
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300000 } } });
  let observer, unsubscribe, rejectRefresh;
  let getStatus = () => new Promise((_, reject) => { rejectRefresh = reject; });
  const { useIssuePlan } = load("components/orders/useIssuePlan", {
    "@tanstack/react-query": {
      useQueryClient: () => cache,
      useQuery: options => {
        if (options.queryKey[0] !== "subscription") return { data: cache.getQueryData(options.queryKey) };
        if (!observer) {
          observer = new QueryObserver(cache, options);
          unsubscribe = observer.subscribe(() => {});
        } else observer.setOptions(options);
        return observer.getCurrentResult();
      },
    },
    "../../lib/api-errors": { httpStatusOf: error => error.status },
    "../../hooks/useSubscriptionRefresh": { SUBSCRIPTION_STATUS_KEY: key },
    "../../lib/subscriptionApi": { subscriptionApi: { getStatus: () => getStatus() }, isDocumentTypeAllowed: () => true },
  });
  const review = () => useIssuePlan({ refresh: true });
  const blocked = plan => !plan.allowed.invoice && !plan.allowed.act;
  try {
    results.check("absent status cannot authorize issuance", blocked(useIssuePlan({ enabled: false })));
    cache.setQueryData(key, { plan: "free" });
    const waiting = review();
    results.check("cached Free cannot select invoice-only during an upgrade refresh",
      blocked(waiting) && waiting.isLoading);
    const sent = [];
    const submit = (plan, type) => plan.runWithPlan(type, async status => sent.push(status.plan + ":" + type));
    const pending = submit(waiting, "invoice");
    rejectRefresh(new Error("offline"));
    await pending;
    results.check("failure while awaiting a refresh never falls back to cached data", !sent.length);
    await waitFor(() => observer.getCurrentResult().isError);
    const failed = review();
    results.check("a failed refresh blocks cached entitlements and offers retry",
      blocked(failed) && !failed.isLoading && failed.status.plan === "free");
    getStatus = async () => ({ plan: "pro", paidPlan: "free" });
    failed.retry();
    await waitFor(() => observer.getCurrentResult().isSuccess);
    const trial = review();
    results.check("retry uses the trial's effective plan", trial.allowed.act && trial.isCurrent());
    getStatus = async () => ({ plan: "free" });
    const refresh = cache.refetchQueries({ queryKey: key });
    results.check("a refresh blocks a stale submit handler before the next render",
      !trial.isCurrent() && blocked(review()));
    const invoice = submit(trial, "invoice");
    const act = submit(trial, "act");
    results.check("neither request starts while the refresh is pending", !sent.length);
    await Promise.all([refresh, invoice, act]);
    results.check("the old handler resumes with only the refreshed permissions", sent.join() === "free:invoice");
    const free = review();
    results.check("resolved Free locks only the act", free.allowed.invoice && !free.allowed.act);

    await checkIssuanceRefresh(results, load, review, cache, key, get => { getStatus = get; });
  } finally {
    unsubscribe?.();
    cache.clear();
  }
}

function issuanceModule(load) {
  const types = load("lib/document-types", { "lucide-react": {} });
  const details = load("lib/document-details", { "./document-types": types, "./document-clock": {} });
  return load("components/orders/issue-documents", {
    "../../lib/subscriptionApi": { isTemplateAllowed: () => true },
    "../../lib/document-types": types,
    "../../lib/document-details": details,
  });
}

async function checkIssuanceRefresh(results, load, review, cache, key, setStatusReader) {
  const { issueDocuments } = issuanceModule(load);
  const act = { from: "", to: "", contractRef: "", completionText: "" };
  const order = { ...sourceOrder, receipts: [] };
  for (const stage of ["draft", "repeat", "invoice", "retry", "failure", "402"]) {
    cache.setQueryData(key, { plan: "business" });
    const { runWithPlan } = review();
    const writes = [];
    let release, fail;
    setStatusReader(() => new Promise((resolve, reject) => { release = resolve; fail = reject; }));
    const refresh = () => void cache.refetchQueries({ queryKey: key });
    const source = stage === "repeat" ? {
      repeat: async () => {
        writes.push("repeat");
        refresh(); // useRepeatOrder invalidates the plan as soon as the copy exists.
        return { order, act };
      },
    } : {
      readDraft: async () => {
        if (stage === "retry") {
          refresh();
          return { ...order, receipts: [listedDocument("a", "act", "failed", { id: order.id })] };
        }
        if (stage === "draft" || stage === "failure") refresh();
        return { ...order, status: "draft" };
      },
      confirm: async () => { writes.push("confirm"); return order; },
      act,
    };
    const issuing = issueDocuments({
      source, runWithPlan,
      read: async () => order,
      documents: stage === "retry" ? ["act"] : ["invoice", "act"],
      templates: { invoice: "standard", act: "standard" },
      create: async (_, { type }) => {
        writes.push(type);
        if (stage === "invoice" && type === "invoice") refresh();
        if (stage === "402" && type === "act") throw Object.assign(new Error(), { status: 402 });
        return {};
      },
    });
    if (stage === "402") {
      const result = await issuing;
      results.check("402 locks the act even when the cached plan still permits it",
        result.blocked === "act" && !result.failure && !review().allowed.act && review().allowed.invoice);
      continue;
    }
    // Let all continuations run, leaving only the status request unresolved.
    await new Promise(resolve => setImmediate(resolve));
    const before = { repeat: "repeat", invoice: "confirm,invoice" }[stage] ?? "";
    results.check(stage + " waits for the in-flight status request", writes.join() === before);
    if (stage === "failure") fail(new Error("offline"));
    else release({ plan: "free" });
    const result = await issuing;
    const expected = { repeat: "repeat,invoice", retry: "", failure: "" }[stage] ?? "confirm,invoice";
    results.check(stage + " respects the refresh without duplicate writes",
      writes.join() === expected && (stage === "failure" ? !result && blockedPlan() : result.blocked === "act"));
  }
  function blockedPlan() {
    const plan = review();
    return !plan.resolved && !plan.isLoading;
  }
}

async function checkIssuance(results, load) {
  const id = SOURCE_ID;
  const confirmed = { ...sourceOrder, receipts: [] };
  const draft = { ...confirmed, status: "draft" };
  const { issueDocuments, confirmDraft } = issuanceModule(load);
  let confirms = 0;
  const lost = async () => {
    confirms++;
    throw new Error("already confirmed");
  };
  const read = async () => confirmed;
  const reconciled = await confirmDraft(draft, lost, read);
  await confirmDraft(reconciled, lost, read);
  results.check("an ambiguous confirmation is settled once", confirms === 1 && reconciled === confirmed);
  const requests = [];
  const issue = () =>
    issueDocuments({
      runWithPlan: (_, send) => send({ plan: "business" }),
      source: {
        readDraft: read,
        confirm: lost,
        act: { from: "", to: "", contractRef: "C1", completionText: "" },
      },
      read,
      documents: ["invoice", "act"],
      templates: { invoice: "standard", act: "classic" },
      create: async (_, body) => {
        requests.push(body);
        if (body.type === "invoice") {
          confirmed.receipts.push(listedDocument("i", "invoice", "processing", { id }));
          throw new Error("dropped");
        }
        if (requests.length === 2) throw new Error("refused");
        return {};
      },
    });
  const result = await issue();
  results.check(
    "a dropped invoice is reconciled before the refused act",
    result.failure?.type === "act" &&
      requests[1]?.details.contractRef === "C1" &&
      requests[1]?.overrides.templateId === "classic",
  );
  await issue();
  confirmed.receipts.push(listedDocument("a", "act", "failed", { id }));
  await issue();
  results.check(
    "only missing or failed documents are retried, frozen details for a failed row",
    requests.map(({ type }) => type).join() === "invoice,act,act,act" &&
      JSON.stringify(requests.at(-1)) === '{"type":"act","details":{}}',
  );
}

export const checkHelpers = async (results) => {
  const load = (name, stubs) => loadTsModule(new URL("../src/" + name + ".ts", import.meta.url), stubs);
  const types = load("lib/document-types", { "lucide-react": {} });
  const kind = load("components/products/item-kind");
  const confirmed = { ...sourceOrder, items: sourceOrder.items.map(item => ({ ...item, kind: "service" })) };
  const { orderTargets } = load("components/orders/order-targets", {
    "../../lib/document-types": types,
    "../products/item-kind": kind,
  });
  const targets = orderTargets(confirmed);
  results.check(
    "service orders do not suggest waybills or goods returns",
    targets.includes("invoice") && !targets.includes("waybill") && !targets.includes("return_note"),
  );
  const mixed = { ...confirmed, items: [...confirmed.items, ...sourceOrder.items] };
  results.check(
    "mixed orders keep goods targets",
    !kind.isServiceOrder(mixed) &&
      orderTargets(mixed).includes("waybill") &&
      orderTargets(mixed).includes("return_note"),
  );
  await checkPlanRefresh(results, load);
  await checkIssuance(results, load);

  results.check(
    "the previous month of a January day is December of the year before",
    JSON.stringify(helpers.previousMonthOf("2027-01-15")) ===
      JSON.stringify({ from: "2026-12-01", to: "2026-12-31" }),
  );
  results.check(
    "a leap February ends on the 29th",
    helpers.previousMonthOf("2028-03-01").to === "2028-02-29",
  );
  results.check("a zero-stock service never needs a top-up",
    helpers.stockShortfalls([{ kind: "service", product_id: "s", qty: 5 }], new Map([["s", 0]])).length === 0);
  const shortfalls = helpers.stockShortfalls(
    [
      { product_id: "p1", product_name: "Hosting", qty: 2 },
      { product_id: "p1", product_name: "Hosting", qty: 1 },
      { product_id: "p2", product_name: "Support", qty: 1 },
    ],
    new Map([
      ["p1", 1],
      ["p2", 5],
    ]),
  );
  results.check(
    "a shortfall sums a product over its lines and names exactly the missing units",
    JSON.stringify(shortfalls) ===
      JSON.stringify([{ productId: "p1", name: "Hosting", available: 1, missing: 2 }]),
    JSON.stringify(shortfalls),
  );
};

export const run = async () => {
  const results = new Results("order repeat");
  await checkHelpers(results);

  await withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(6000);
    const { seen, state } = await setup(page);
    const dialog = await openRepeatFromRow(page);
    await dialog.getByText(STOCKED.name).waitFor();
    await dialog.getByText(`${STOCKED.quantity} in stock`).waitFor();
    results.check(
      "the dialog offers no stock top-up when the stock covers the repeat",
      (await dialog.getByRole("checkbox").count()) === 0,
    );
    const from = await dialog.getByLabel("Period start").inputValue();
    const to = await dialog.getByLabel("Period end").inputValue();
    results.check(
      "the act period is prefilled with a whole previous month",
      /^\d{4}-\d{2}-01$/.test(from) && to.slice(0, 7) === from.slice(0, 7),
      `${from} – ${to}`,
    );

    await dialog.getByRole("button", { name: "Repeat", exact: true }).click();
    await waitFor(() => seen.documents.length === 2, { label: "invoice and act requests" });
    results.check(
      "one repeat is sent, confirmed, without a top-up and with an Idempotency-Key",
      seen.repeats.length === 1 &&
        seen.repeats[0].body.confirm === true &&
        seen.repeats[0].body.topUpShortfall === false &&
        typeof seen.repeats[0].key === "string" &&
        seen.repeats[0].key.length > 0,
      JSON.stringify(seen.repeats),
    );
    results.check(
      "the invoice is issued first, then the act with the contract and the period",
      isInvoice(seen.documents[0]) &&
        seen.documents.every((body) => body.includes('"templateId":"standard"')) &&
        isAct(seen.documents[1]) &&
        seen.documents[1].includes("Contract 12") &&
        seen.documents[1].includes(from) &&
        seen.documents[1].includes(to),
      seen.documents.join(" | "),
    );
    await waitFor(() => state.requests.includes(`GET /orders/${NEW_ID}`), { label: "new order opened" });
    results.check("the new order is opened afterwards", true);
  });

  await withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(6000);
    const { seen } = await setup(page, { stock: 0 });
    const dialog = await openRepeatFromRow(page);
    const topUp = dialog.getByRole("checkbox");
    await topUp.waitFor();
    results.check(
      "a shortfall offers a pre-checked top-up of exactly the missing units",
      (await topUp.isChecked()) &&
        (await dialog.innerText()).includes("0 of") &&
        (await dialog.innerText()).includes("add 1 and repeat"),
      await dialog.innerText(),
    );
    await topUp.uncheck();
    results.check(
      "without the top-up the repeat is blocked",
      (await dialog
        .getByRole("button", { name: "Repeat", exact: true })
        .getAttribute("aria-disabled")) === "true",
    );
    await topUp.check();
    await dialog.getByRole("button", { name: "Repeat", exact: true }).click();
    await waitFor(() => seen.repeats.length === 1, { label: "repeat request" });
    results.check(
      "the top-up is sent with the repeat",
      seen.repeats[0].body.topUpShortfall === true,
      JSON.stringify(seen.repeats),
    );
  });

  await withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(6000);
    const { seen, state } = await setup(page, { plan: "free", trial: { status: "available" } });
    const actAllowed = (subscriptionStatusFor("free").limits.allowedDocumentTypes ?? []).includes("act");
    const dialog = await openRepeatFromRow(page);
    if (actAllowed) {
      results.check("the free plan includes acts: nothing to lock", true);
      return;
    }
    const locked = dialog.getByTestId("repeat-locked-act");
    await locked.waitFor();
    results.check(
      "on a plan without acts and a trial available, the locked act links to the trial",
      (await locked.getByRole("link", { name: "Start a free trial" }).getAttribute("href")) ===
        "/settings?tab=subscription",
    );
    await dialog.getByRole("button", { name: "Repeat", exact: true }).click();
    await waitFor(() => state.requests.includes(`GET /orders/${NEW_ID}`), { label: "new order opened" });
    results.check(
      "no act is requested on a plan without acts",
      seen.repeats.length === 1 && !seen.documents.some(isAct),
      seen.documents.join(" | "),
    );
  });

  for (const [label, trial] of [
    ["a refused trial start", { status: "unavailable" }],
    ["a used trial or an earlier payment", null],
  ]) {
    await withPage(VIEWPORT, async (page) => {
      page.setDefaultTimeout(6000);
      await setup(page, { plan: "free", trial, billing: true });
      if ((subscriptionStatusFor("free").limits.allowedDocumentTypes ?? []).includes("act")) return;
      const dialog = await openRepeatFromRow(page);
      const locked = dialog.getByTestId("repeat-locked-act");
      await locked.waitFor();
      const upgrade = locked.getByRole("link", { name: "Upgrade to Start" });
      await upgrade.waitFor();
      results.check(
        `on a plan without acts and ${label}, the locked act offers the upgrade, not the trial`,
        (await upgrade.getAttribute("href")) === "/settings?tab=subscription" &&
          (await locked.getByText("Start a free trial").count()) === 0,
        await locked.innerText(),
      );
    });
  }

  await withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(6000);
    const { seen, state } = await setup(page, { failAct: true });
    const dialog = await openRepeatFromRow(page);
    await dialog.getByRole("button", { name: "Repeat", exact: true }).click();
    await page.getByText("The order was created, but the").first().waitFor();
    await waitFor(() => state.requests.includes(`GET /orders/${NEW_ID}`), { label: "new order opened" });
    results.check(
      "a refused act still lands on the new order, where it can be created",
      seen.documents.length === 2 && isAct(seen.documents[1]),
      seen.documents.join(" | "),
    );
  });

  await withPage(VIEWPORT, async (page) => {
    page.setDefaultTimeout(6000);
    await setup(page, { orders: [cancelledOrder, sourceOrder] });
    await page.goto(`${BASE_URL}/orders`);
    await page.getByTestId("repeat-last-month").click();
    const dialog = page.getByTestId("repeat-order-dialog");
    await dialog.waitFor();
    const text = await dialog.innerText();
    results.check(
      '"Repeat last month" skips a cancelled order and opens the newest repeatable one',
      text.includes("Monthly Client") && !text.includes("Gone Client"),
      text,
    );
  });

  return results;
};
