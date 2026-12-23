import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import {
  BASE_URL,
  createState,
  installApiMocks,
  withPage,
} from "./support/harness.mjs";
import { subscriptionStatusFor } from "./support/fixtures.mjs";
import { Results } from "./support/runner.mjs";
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const load = (path, mocks, replace = (value) => value) => {
  const source = ts.transpileModule(replace(read(path)), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const exports = {};
  vm.runInNewContext(source, {
    exports,
    require: (name) => mocks[name],
    console,
  });
  return exports;
};
export const run = async () => {
  const results = new Results("disabled billing");
  const { resolveBillingEnabled } = load(
    "../src/providers/billing-enabled.ts",
    {},
  );
  for (const value of [undefined, false, "false"])
    results.check(
      `flag ${String(value)} defaults/off`,
      resolveBillingEnabled(value) === false,
    );
  for (const value of [true, "true"])
    results.check(`flag ${value} on`, resolveBillingEnabled(value) === true);
  for (const value of ["", "0", "FALSE", 1, null]) {
    let rejected = false;
    try {
      resolveBillingEnabled(value);
    } catch {
      rejected = true;
    }
    results.check(`invalid flag ${JSON.stringify(value)} rejected`, rejected);
  }
  let calls = 0;
  const { useCheckout } = load("../src/hooks/useCheckout.ts", {
    react: { useState: () => [null, () => {}], useEffect: () => {} },
    "../providers/BillingProvider": {
      useBilling: () => ({ billingEnabled: false }),
    },
    "./useTranslation": { useTranslation: () => ({ t: (x) => x }) },
    "../lib/subscriptionApi": {
      subscriptionApi: { checkout: () => calls++, portal: () => calls++ },
    },
    "../lib/plan-intent": {
      readPromoCode: () => {
        calls++;
        return null;
      },
      clearPromoCode: () => calls++,
    },
    "react-hot-toast": { error: () => calls++ },
  });
  const checkout = useCheckout();
  await checkout.handleUpgrade("pro");
  await checkout.handleManage();
  results.check(
    "programmatic disabled checkout/portal have no effects",
    calls === 0,
  );
  const { isBillingAllowedOn } = load("../src/providers/billing-route.ts", {});
  results.check(
    "billing is checked on app pages but never on the public share page",
    isBillingAllowedOn("/") && isBillingAllowedOn("/settings") && !isBillingAllowedOn("/r/abc123"),
  );
  results.check(
    "the public share check ignores case, like the router (/R/<token> is the same page)",
    !isBillingAllowedOn("/R/abc123") && isBillingAllowedOn("/reports"),
  );
  for (const [buildFlag, pathname, expectedRequests, effectRuns = 1] of [
    [false, "/", 0],
    [true, "/", 1],
    [true, "/r/abc123", 0],
    [true, "/R/abc123", 0],
    // Coming back from /r/ re-runs the effect; it must reuse the first initialization.
    [true, "/", 1, 2],
  ]) {
    const effects = [];
    let requests = 0;
    const react = {
      createContext: () => ({ Provider: "provider" }),
      useContext: () => ({}),
      useState: (x) => [x, () => {}],
      useRef: (x) => ({ current: x }),
      useMemo: (fn) => fn(),
      useEffect: (fn) => effects.push(fn),
      createElement: () => ({}),
    };
    const { BillingProvider } = load(
      "../src/providers/BillingProvider.tsx",
      {
        react,
        "../lib/api": {
          api: {
            get: async () => {
              requests++;
              return { data: { billingEnabled: false } };
            },
          },
        },
        "./billing-enabled": { resolveBillingEnabled },
        "./billing-route": { isBillingAllowedOn },
        // Promo capture has its own coverage in plan-intent.spec.mjs; here it must stay inert.
        "./promo-capture": { usePromoCapture: () => {} },
        "react-router-dom": { useLocation: () => ({ pathname }) },
      },
      (source) =>
        source.replaceAll(
          "import.meta.env",
          JSON.stringify({
            VITE_BILLING_ENABLED: String(buildFlag),
            PROD: true,
          }),
        ),
    );
    BillingProvider({ children: null });
    for (let run = 0; run < effectRuns; run += 1) effects.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 0));
    results.check(
      `build flag ${buildFlag} on ${pathname}${effectRuns > 1 ? " (effect re-run)" : ""}, asks the backend ${expectedRequests} time(s)`,
      requests === expectedRequests,
      `requests=${requests}`,
    );
  }
  await withPage({ viewport: { width: 1280, height: 900 } }, async (page) => {
    const state = createState();
    await installApiMocks(page, state);
    const requests = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto(BASE_URL + "/uk");
    await page.waitForLoadState("networkidle");
    results.check(
      "public pricing purchase surface hidden",
      (await page.locator('a[href="#pricing"]').count()) === 0 &&
        (await page.locator(".landing-pricing-card").count()) === 0,
    );
    const fiscal = JSON.parse(read("../src/locales/uk/translation.json")).landing.faq.fiscal;
    const topic = page.locator("details").filter({ has: page.getByText(fiscal.question, { exact: true }) });
    await topic.locator("summary").click();
    results.check("Ukrainian fiscal FAQ remains visible", await topic.getByText(fiscal.answer, { exact: true }).isVisible(), fiscal.answer);
    // The sample receipt also uses hryvnias. Only subscription estimates depend on billing.
    const monthlyEstimates = await page.getByText(/≈\s*[\d\s]+₴/).allTextContents();
    results.check("billing off hides UAH subscription estimates", monthlyEstimates.length === 0, monthlyEstimates.join(", "));
    await page.evaluate(() => localStorage.setItem("rm.planIntent", JSON.stringify({ plan: "pro", at: Date.now() })));
    await page.route("**/api/v1/subscription/status", route => route.fulfill({ json: subscriptionStatusFor("free") }));
    await page.goto(BASE_URL + "/dashboard");
    await page.getByTestId("first-steps").waitFor();
    results.check("billing off hides chosen-plan offers", !(await page.getByRole("dialog", { name: /chosen plan/i }).count()) &&
      !(await page.getByRole("button", { name: /view your chosen/i }).count()));
    await page.unroute("**/api/v1/subscription/status");
    await page.goto(BASE_URL + "/settings?tab=subscription");
    await page
      .getByText("Payments are currently unavailable.", { exact: false })
      .waitFor();
    results.check(
      "settings preserves the top plan (shown as Pro) and usage",
      /\bPro\b/.test(await page.locator("main").innerText()),
    );
    results.check(
      "settings has no purchase/manage buttons",
      (await page
        .getByRole("button", {
          name: /upgrade|manage subscription|choose pro|choose business/i,
        })
        .count()) === 0,
    );
    results.check(
      "disabled page never contacts Creem or payment routes",
      !requests.some((url) =>
        /creem\.io|subscription\/(checkout|portal)/.test(url),
      ),
    );
  });
  return results;
};
