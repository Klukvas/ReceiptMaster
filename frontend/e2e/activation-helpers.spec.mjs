import { loadTsModule } from "./support/transpile.mjs";
import { Results } from "./support/runner.mjs";

const load = (name, stubs) =>
  loadTsModule(new URL("../src/" + name + ".ts", import.meta.url), stubs);

export async function run() {
  const results = new Results("activation helpers");
  const { parsePlanSlug, approxUahMonthly } = load("lib/plan-catalog");
  for (const [slug, expected] of [
    ["start", "pro"],
    ["pro", "business"],
    ["business", "business"],
    ["xyz", null],
    ["", null],
    [null, null],
  ])
    results.check("plan slug " + slug, parsePlanSlug(slug) === expected);
  results.check(
    "monthly estimates round to five",
    approxUahMonthly("pro") === 375 && approxUahMonthly("business") === 790,
  );
  const { savePlanIntent, readPlanIntent } = load("lib/plan-intent", {
    "./plan-catalog": load("lib/plan-catalog"),
  });
  const store = {
    value: null,
    getItem() {
      return this.value;
    },
    setItem(_, value) {
      this.value = value;
    },
    removeItem() {
      this.value = null;
    },
  };
  savePlanIntent("pro", 0, store);
  const expiry = 14 * 86400000;
  results.check(
    "valid until expiry",
    readPlanIntent(expiry - 1, store) === "pro",
  );
  results.check(
    "expired entry removed",
    readPlanIntent(expiry, store) === null && store.value === null,
  );
  for (const raw of [
    "{",
    "null",
    '{"plan":"free","at":0}',
    '{"plan":"pro","at":"0"}',
  ]) {
    store.value = raw;
    results.check("invalid entry " + raw, readPlanIntent(1, store) === null);
  }
  const { orderCreateBody, ensureDraftOrder } = load(
    "components/onboarding/onboarding-entities",
    {
      axios: {},
      "../../lib/idempotency-key": {},
      "../../lib/ua-requisites": load("lib/ua-requisites"),
      "../products/product-update": {},
    },
  );
  const product = { id: "p", quantity: 1 },
    recipient = { id: "r" };
  results.check(
    "one stocked unit and both parties",
    JSON.stringify(orderCreateBody(product, recipient)) ===
      JSON.stringify({ recipientId: "r", items: [{ productId: "p", qty: 1 }] }),
  );
  results.check(
    "skip without stock, product or customer",
    !orderCreateBody({ ...product, quantity: 0 }, recipient) &&
      !orderCreateBody(undefined, recipient) &&
      !orderCreateBody(product, undefined),
  );
  let submitted = false;
  const skipped = await ensureDraftOrder(null, null, orderCreateBody(product, recipient), async () => {
    submitted = true;
    return "unexpected";
  }, () => {});
  results.check("a missing user skips the draft even with eligible stock", skipped === null && !submitted);
  return results;
}
