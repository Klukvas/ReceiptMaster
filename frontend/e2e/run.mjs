// Entry point for the e2e regression suite.
//
//   yarn --cwd frontend e2e            # every spec
//   yarn --cwd frontend e2e receipt    # only specs whose name matches
//
// Starts its own Vite dev server unless one is already listening on
// E2E_BASE_URL (default http://127.0.0.1:5231). The suite drives the real app;
// only the HTTP API and the receipt socket are mocked.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { BASE_URL, WS_PORT } from "./support/harness.mjs";

const SPECS = [
  { name: "tools-wave2", load: () => import("./tools-wave2.spec.mjs") },
  { name: "tools", load: () => import("./tools.spec.mjs") },
  { name: "design-audit-fixes", load: () => import("./design-audit-fixes.spec.mjs") },
  { name: "public-report-regressions", load: () => import("./public-report-regressions.spec.mjs") },
  { name: "dashboard-profile-regressions", load: () => import("./dashboard-profile-regressions.spec.mjs") },
  { name: "billing-disabled", load: () => import("./billing-disabled.spec.mjs") },
  { name: "plan-gating", load: () => import("./plan-gating.spec.mjs") },
  { name: "proxy-audit", load: () => import("./proxy-audit.spec.mjs") },
  { name: "infra-audit", load: () => import("./infra-audit.spec.mjs") },
  { name: "order-audit", load: () => import("./order-audit.spec.mjs") },
  { name: "dropdown-position", load: () => import("./dropdown-position.spec.mjs") },
  { name: "mobile-product-dropdown", load: () => import("./mobile-product-dropdown.spec.mjs") },
  { name: "receipt-socket-url", load: () => import("./receipt-socket-url.spec.mjs") },
  { name: "receipt-progress", load: () => import("./receipt-progress.spec.mjs") },
  { name: "receipt-socket-revoked", load: () => import("./receipt-socket-revoked.spec.mjs") },
  { name: "auth-multitab", load: () => import("./auth-multitab.spec.mjs") },
  { name: "product-form-conflict", load: () => import("./product-form-conflict.spec.mjs") },
  { name: "product-similar-hint", load: () => import("./product-similar-hint.spec.mjs") },
  { name: "recipient-delete-conflict", load: () => import("./recipient-delete-conflict.spec.mjs") },
  { name: "profit-lifecycle", load: () => import("./profit-lifecycle.spec.mjs") },
  { name: "chunk-recovery", load: () => import("./chunk-recovery.spec.mjs") },
  { name: "activation-helpers", load: () => import("./activation-helpers.spec.mjs") },
  { name: "first-steps", load: () => import("./first-steps.spec.mjs") },
  { name: "plan-intent", load: () => import("./plan-intent.spec.mjs") },
  { name: "trial-banner", load: () => import("./trial-banner.spec.mjs") },
  { name: "onboarding", load: () => import("./onboarding.spec.mjs") },
  { name: "legal-pages", load: () => import("./legal-pages.spec.mjs") },
  { name: "consent-banner", load: () => import("./consent-banner.spec.mjs") },
  { name: "locale-parity", load: () => import("./locale-parity.spec.mjs") },
  { name: "ui-helpers", load: () => import("./ui-helpers.spec.mjs") },
  { name: "api-errors", load: () => import("./api-errors.spec.mjs") },
  { name: "auth-inline-errors", load: () => import("./auth-inline-errors.spec.mjs") },
  { name: "orders-select-all", load: () => import("./orders-select-all.spec.mjs") },
  { name: "order-repeat", load: () => import("./order-repeat.spec.mjs") },
  { name: "service-documents", load: () => import("./service-documents.spec.mjs") },
  { name: "service-navigation", load: () => import("./service-navigation.spec.mjs") },
  { name: "uiq-public", load: () => import("./uiq-public.spec.mjs") },
  { name: "site-prerender", load: () => import("./site-prerender.spec.mjs") },
  { name: "blog-prerender", load: () => import("./blog-prerender.spec.mjs") },
  { name: "a11y-names", load: () => import("./a11y-names.spec.mjs") },
  { name: "uiq-auth", load: () => import("./uiq-auth.spec.mjs") },
  { name: "password-reset", load: () => import("./password-reset.spec.mjs") },
  { name: "google-sign-in", load: () => import("./google-sign-in.spec.mjs") },
  { name: "email-unsubscribe", load: () => import("./email-unsubscribe.spec.mjs") },
  { name: "uiq-dashboard", load: () => import("./uiq-dashboard.spec.mjs") },
  { name: "uiq-receipts", load: () => import("./uiq-receipts.spec.mjs") },
  { name: "uiq-orders", load: () => import("./uiq-orders.spec.mjs") },
  { name: "uiq-lists", load: () => import("./uiq-lists.spec.mjs") },
  { name: "uiq-shell", load: () => import("./uiq-shell.spec.mjs") },
  { name: "uiq-leftovers", load: () => import("./uiq-leftovers.spec.mjs") },
  { name: "document-form", load: () => import("./document-form.spec.mjs") },
  { name: "back-closes-modal", load: () => import("./back-closes-modal.spec.mjs") },
  { name: "requisites-parity", load: () => import("./requisites-parity.spec.mjs") },
  { name: "document-types-parity", load: () => import("./document-types-parity.spec.mjs") },
  { name: "documents-orders", load: () => import("./documents-orders.spec.mjs") },
  { name: "documents-page", load: () => import("./documents-page.spec.mjs") },
  { name: "documents-hardening", load: () => import("./documents-hardening.spec.mjs") },
  { name: "documents-dialogs", load: () => import("./documents-dialogs.spec.mjs") },
  { name: "documents-review", load: () => import("./documents-review.spec.mjs") },
  { name: "settings-numbering", load: () => import("./settings-numbering.spec.mjs") },
  { name: "settings-signoff", load: () => import("./settings-signoff.spec.mjs") },
  { name: "requisites-forms", load: () => import("./requisites-forms.spec.mjs") },
  { name: "numbering-format-parity", load: () => import("./numbering-format-parity.spec.mjs") },
  { name: "tax-id-checksum", load: () => import("./tax-id-checksum.spec.mjs") },
];

const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STARTUP_TIMEOUT_MS = 60000;

const isServerUp = async () => {
  try {
    const response = await fetch(BASE_URL, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
};

const startDevServer = async () => {
  const { port } = new URL(BASE_URL);
  const child = spawn(
    "npx",
    ["vite", "--port", port, "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: FRONTEND_DIR,
      env: { ...process.env, VITE_WS_URL: `http://127.0.0.1:${WS_PORT}` },
      stdio: "ignore",
    },
  );

  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (!(await isServerUp())) {
    if (child.exitCode !== null) {
      throw new Error(`Vite exited with code ${child.exitCode} before serving ${BASE_URL}`);
    }
    if (Date.now() > deadline) {
      child.kill("SIGTERM");
      throw new Error(`Vite did not start serving ${BASE_URL} within ${STARTUP_TIMEOUT_MS}ms`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  process.stdout.write(`started a dev server on ${BASE_URL}\n`);
  return () => child.kill("SIGTERM");
};

const main = async () => {
  const filter = process.argv[2];
  const selected = SPECS.filter((spec) => !filter || spec.name.includes(filter));
  // An empty selection or a spec that records nothing must not read as a pass.
  if (selected.length === 0) {
    const names = SPECS.map((spec) => spec.name).join(", ");
    throw new Error(`No spec matches "${filter}". Available: ${names}`);
  }

  const stopServer = (await isServerUp()) ? null : await startDevServer();

  let failed = 0;
  let total = 0;
  const empty = [];

  try {
    for (const spec of selected) {
      process.stdout.write(`\n${spec.name}\n`);
      const results = await (await spec.load()).run();
      if (results.cases.length === 0) empty.push(spec.name);
      total += results.cases.length;
      failed += results.failed.length;
    }
  } finally {
    stopServer?.();
  }

  process.stdout.write(`\n${total - failed}/${total} checks passed\n`);
  if (empty.length > 0) {
    process.stdout.write(`specs that recorded no checks: ${empty.join(", ")}\n`);
  }
  process.exit(failed === 0 && empty.length === 0 ? 0 : 1);
};

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exit(1);
});
