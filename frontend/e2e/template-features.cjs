const { chromium } = require("playwright");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const sharp = require("sharp");
const origin = process.env.TEMPLATE_FIXTURE_URL || "http://127.0.0.1:4327";
// Same default as backend/test/serve-template-features.ts, outside the repository.
const output = path.resolve(
  process.env.TEMPLATE_EVIDENCE ||
    path.join(os.tmpdir(), "receiptmaster-template-features"),
);
const results = [];
async function check(name, operation) {
  await operation();
  results.push({ name, status: "pass" });
  process.stdout.write(`PASS ${name}\n`);
}
(async () => {
  fs.mkdirSync(output, { recursive: true });
  // Playwright's bundled Chromium unless E2E_CHROME_PATH names another binary.
  const browser = await chromium.launch(
    process.env.E2E_CHROME_PATH
      ? { executablePath: process.env.E2E_CHROME_PATH }
      : {},
  );
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  const errors = [];
  page.on("pageerror", (value) => errors.push(value.message));
  const state = async () => (await fetch(`${origin}/fixture/state`)).json();
  const control = (data) =>
    fetch(`${origin}/fixture/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  // Settings sections are ARIA tabs; the action buttons keep the button role.
  const tab = (name) =>
    page
      .getByRole("tab", { name, exact: true })
      .or(page.getByRole("button", { name, exact: true }))
      .click();
  const field = (name) => page.getByLabel(name, { exact: true });
  // The save bar can briefly show the same text while the draft is still busy.
  const savedToast = page
    .locator('div[role="status"][aria-live="polite"]')
    .filter({ hasText: /^Saved settings$/ });
  // Settings > Documents shows one sub-tab at a time: the company fields on "Company details",
  // the rest of the design on "Design". One draft spans both, so switching keeps every edit.
  const section = (name) =>
    page
      .getByRole("tablist", { name: "Documents sections" })
      .getByRole("tab", { name, exact: true })
      .click();
  // Rarely needed options sit in closed groups (<details>); open one by its summary.
  const openGroup = (summary) =>
    page.getByText(summary, { exact: true }).click();
  try {
    await page.goto(origin);
    await field("Company Name").waitFor();
    await check("loads current SettingsPage and saved company", async () =>
      assert.equal(await field("Company Name").inputValue(), "Saved LLC"),
    );
    await section("Design");
    await openGroup("Fine-tune dates, time and currency");
    await check(
      "legacy numeric date remains the default and includes four-digit year",
      async () => {
        assert.equal(await field("Date format").inputValue(), "numeric");
        assert.match(await page.getByText(/^Example:/).innerText(), /2026/);
      },
    );
    await field("Document Title").fill("");
    await tab("Save changes");
    await check(
      "blank custom title is required without losing the draft",
      async () => {
        assert.equal(
          await field("Document Title").evaluate(
            (el) => el.validity.valueMissing,
          ),
          true,
        );
        assert.equal(await field("Document Title").inputValue(), "");
      },
    );
    await field("Document Title").fill("   ");
    await tab("Update now");
    await check(
      "whitespace custom title shows friendly validation and retains draft",
      async () => {
        // Said under the field itself and again by the preview it blocks.
        await page
          .getByRole("alert")
          .filter({ hasText: "Enter a title" })
          .first()
          .waitFor();
        assert.equal(
          await page
            .getByRole("alert")
            .filter({ hasText: "Enter a title" })
            .count(),
          2,
        );
        assert.equal(await field("Document Title").inputValue(), "   ");
        assert.equal(
          (await state()).defaults.config.title.text,
          "Saved invoice",
        );
      },
    );
    await field("Document Title").fill("Invoice");
    await tab("Discard changes");
    await section("Company details");
    await page.evaluate(() =>
      history.pushState(
        { ...history.state, idx: history.state.idx + 1 },
        "",
        "?historyGuard=1",
      ),
    );
    await field("Company Name").fill("History draft");
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.evaluate(() => history.back());
    await page.waitForURL("**/?historyGuard=1");
    await check(
      "cancelled browser Back preserves the unsaved draft",
      async () => {
        assert.equal(await field("Company Name").inputValue(), "History draft");
      },
    );
    await tab("Discard changes");
    await field("Company Name").fill("Unsaved Studio");
    await section("Design");
    await field("Template").selectOption("branded");
    await field("Closing line").fill("Draft footer");
    await openGroup("Payment and delivery terms (not used by this template)");
    await field("Payment terms").fill("Net 45 retained");
    await check(
      "contextual warning preserves unsupported Proforma terms in Branded",
      async () => {
        assert.match(
          // The design editor; numbering rows below it are forms of their own.
          await page.locator("form").first().innerText(),
          /does not print terms/,
        );
        assert.equal(
          await field("Payment terms").inputValue(),
          "Net 45 retained",
        );
      },
    );
    const png = await sharp({
      create: { width: 900, height: 100, channels: 4, background: "blue" },
    })
      .png()
      .toBuffer();
    // The logo input of the design editor, not the signature/stamp uploads further down.
    await page.locator("form").first().locator('input[type="file"]').setInputFiles({
      name: "staged-logo.png",
      mimeType: "image/png",
      buffer: png,
    });
    const before = await state();
    // The preview renders by itself shortly after the last change.
    const preview = await page.waitForResponse(
      (response) => response.url().endsWith("/receipts/preview"),
      { timeout: 15000 },
    );
    await check(
      "actual personalized PDF preview returns PDF bytes without persistence",
      async () => {
        assert.equal(preview.status(), 201);
        const bytes = await preview.body();
        assert.equal(bytes.subarray(0, 4).toString(), "%PDF");
        fs.writeFileSync(path.join(output, "browser-preview.pdf"), bytes);
        const after = await state();
        assert.deepEqual(after.defaults, before.defaults);
        assert.deepEqual(after.objectKeys, before.objectKeys);
        assert.deepEqual(after.writes, before.writes);
      },
    );
    await check(
      "preview exposes an Open PDF link backed by valid PDF bytes",
      async () => {
        assert.match(
          await page
            .getByRole("link", { name: "Open the preview in a new tab" })
            .getAttribute("href"),
          /^blob:/,
        );
      },
    );
    await page
      .getByText("The preview shows your changes.", { exact: true })
      .waitFor();
    // A render is in flight (the server is slow) when the draft changes again.
    await control({ previewDelay: 1600 });
    await tab("Update now");
    await page.getByText("Updating the preview…", { exact: true }).waitFor();
    await section("Company details");
    await field("Company Name").fill("Latest draft");
    await page.waitForTimeout(1900);
    await check("late preview cannot mark an edited draft current", async () =>
      assert.equal(
        await page
          .getByText("The preview shows your changes.", { exact: true })
          .count(),
        0,
      ),
    );
    await control({ previewDelay: 0 });
    // Leaving the sub-tab unmounted its groups, so the format group starts closed again.
    await section("Design");
    await openGroup("Fine-tune dates, time and currency");
    await page.getByRole("radio", { name: "Ukrainian" }).click();
    await field("Number format").selectOption("de-DE");
    await field("Time zone").fill("Europe/Kyiv");
    await check(
      "one draft retains company, terms and staged logo",
      async () => {
        assert.equal(
          await field("Payment terms").inputValue(),
          "Net 45 retained",
        );
        assert.equal(await page.getByText(/staged-logo\.png/).count(), 1);
        await section("Company details");
        assert.equal(await field("Company Name").inputValue(), "Latest draft");
      },
    );
    // On this sub-tab the preview is the taller column, so a render still settling can shift
    // the Save bar under the pointer; save once the preview shows the draft.
    await page
      .getByText("The preview shows your changes.", { exact: true })
      .waitFor();
    await tab("Save changes");
    await savedToast.waitFor();
    await check(
      "one Save atomically commits company/design/language/formatting/logo",
      async () => {
        const value = (await state()).defaults;
        assert.equal(value.config.company.companyName, "Latest draft");
        assert.equal(value.config.documentLanguage, "uk");
        assert.equal(value.config.formatting.numberLocale, "de-DE");
        assert.equal(value.config.paymentTerms, "Net 45 retained");
        assert.ok(value.config.logo.assetId);
        assert.equal(value.revision, 1);
      },
    );
    await field("Company Name").fill("Discard me");
    await section("Design");
    await tab("Remove logo");
    await tab("Reset the look to defaults");
    await tab("Discard changes");
    await check(
      "Discard reverses company changes, logo removal and design reset",
      async () => {
        assert.equal(await field("Closing line").inputValue(), "Draft footer");
        assert.equal((await state()).defaults.revision, 1);
        await section("Company details");
        assert.equal(await field("Company Name").inputValue(), "Latest draft");
      },
    );
    await section("Design");
    await openGroup("Saved sets of settings");
    await field("Name for the set").fill("Team preset");
    await tab("Save as a new set");
    // Set names are listed without their internal revision.
    await page
      .getByText("Team preset", { exact: true })
      .waitFor({ state: "attached" });
    await check("Save as preset leaves account defaults unchanged", async () =>
      assert.equal((await state()).defaults.revision, 1),
    );
    await field("Closing line").fill("Preset version two");
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().includes("/settings/document-presets/") &&
          response.request().method() === "PUT" &&
          response.ok(),
      ),
      tab("Update the selected set"),
    ]);
    await check(
      "Update preset preserves its revision and keeps account defaults unchanged",
      async () =>
        assert.equal(
          (await state()).defaults.config.footerTitle,
          "Draft footer",
        ),
    );
    await tab("Discard changes");
    await field("Saved sets").selectOption({ label: "Team preset" });
    await check(
      "selecting a preset alone does not apply or save it",
      async () => {
        assert.equal(await field("Closing line").inputValue(), "Draft footer");
        assert.equal((await state()).defaults.revision, 1);
      },
    );
    await tab("Apply set");
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll("textarea")).some(
        (value) => value.value === "Preset version two",
      ),
    );
    await check(
      "Use preset explicitly copies settings into unsaved draft",
      async () => {
        assert.equal(
          await field("Closing line").inputValue(),
          "Preset version two",
        );
        assert.equal((await state()).defaults.revision, 1);
      },
    );
    await control({ failCommit: true });
    await tab("Save changes");
    await page.getByRole("alert").waitFor();
    await check(
      "failed DB commit preserves draft and active account defaults",
      async () => {
        assert.equal(
          await field("Closing line").inputValue(),
          "Preset version two",
        );
        assert.equal((await state()).defaults.revision, 1);
      },
    );
    await control({ failCommit: false });
    // A fast run can still have the first save's toast in the DOM.
    await savedToast.waitFor({ state: "detached" });
    await tab("Save changes");
    await savedToast.waitFor();
    const stale = await state();
    await fetch(`${origin}/api/v1/settings/document-config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        config: {
          ...stale.defaults.config,
          footerTitle: "Concurrent saved footer",
        },
        expectedRevision: stale.defaults.revision,
      }),
    });
    await field("Closing line").fill("My conflict draft");
    await tab("Save changes");
    await page.getByRole("alert").waitFor();
    await check(
      "CAS conflict preserves draft with concrete reload/discard recovery",
      async () => {
        assert.match(
          await page.getByRole("alert").innerText(),
          /changed elsewhere/,
        );
        assert.equal(
          await field("Closing line").inputValue(),
          "My conflict draft",
        );
      },
    );
    await tab("Load the latest settings");
    await tab("Discard changes");
    await check(
      "reload then Discard adopts the newly saved version",
      async () =>
        assert.equal(
          await field("Closing line").inputValue(),
          "Concurrent saved footer",
        ),
    );
    await page.screenshot({
      path: path.join(output, "settings-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(output, "settings-mobile.png"),
      fullPage: true,
    });
    await check("mobile editor fits viewport", async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1,
        ),
      ),
    );
    await page.setViewportSize({ width: 1440, height: 1100 });
    await page.getByTitle("More actions").click();
    await page.getByRole("menuitem", { name: "Customize document" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await check(
      "Orders action opens the same editor in document-only scope",
      async () => assert.match(await dialog.innerText(), /this document only/i),
    );
    // Every group in the dialog starts closed; only the preview is open.
    await dialog.getByText("Texts on the document", { exact: true }).click();
    await dialog
      .getByLabel("Closing line", { exact: true })
      .fill("Only this document");
    const revision = (await state()).defaults.revision;
    await dialog
      .getByRole("button", { name: "Create the document", exact: true })
      .click();
    await dialog.waitFor({ state: "hidden" });
    await check(
      "document override generation leaves account defaults unchanged",
      async () => {
        const value = await state();
        assert.equal(value.defaults.revision, revision);
        assert.equal(value.receipts.length, 1);
        assert.equal(value.receipts[0].status, "processing");
      },
    );
    await fetch(`${origin}/fixture/run-jobs`, { method: "POST" });
    await page.reload();
    // The reload keeps ?section=design, so the design editor is what loads.
    await field("Closing line").waitFor();
    await page.getByTitle("More actions").click();
    await page.getByRole("menuitem", { name: "Customize document" }).click();
    const replacementDialog = page.getByRole("dialog");
    await replacementDialog.waitFor();
    await replacementDialog
      .getByText("Texts on the document", { exact: true })
      .click();
    await replacementDialog
      .getByLabel("Closing line", { exact: true })
      .fill("Explicit replacement");
    await replacementDialog
      .getByRole("button", { name: "Update document", exact: true })
      .click();
    // Replacing asks first, in the app's own dialog rather than the browser's.
    await page
      .getByRole("dialog")
      .filter({ hasText: "update its existing share links" })
      .last()
      .getByRole("button", { name: "Update document", exact: true })
      .click();
    await replacementDialog.waitFor({ state: "hidden" });
    await check(
      "explicit replacement keeps the active generated document available",
      async () => {
        const value = await state();
        assert.equal(value.receipts[0].status, "generated");
        assert.equal(value.receipts[0].replacement_status, "processing");
        const response = await fetch(
          `${origin}/api/v1/receipts/${value.receipts[0].id}/pdf`,
        );
        assert.equal(response.status, 200);
        assert.equal(
          Buffer.from(await response.arrayBuffer())
            .subarray(0, 4)
            .toString(),
          "%PDF",
        );
        assert.equal(value.defaults.revision, revision);
      },
    );
    await fetch(`${origin}/fixture/run-jobs`, { method: "POST" });
    await check(
      "replacement promotes a new active version and preserves defaults",
      async () => {
        const value = await state();
        assert.equal(value.receipts[0].active_revision, 2);
        assert.equal(value.receipts[0].replacement_status, null);
        assert.equal(value.defaults.revision, revision);
      },
    );
    await check("no browser runtime errors", async () =>
      assert.deepEqual(errors, []),
    );
    fs.writeFileSync(
      path.join(output, "browser-results.json"),
      JSON.stringify(results, null, 2),
    );
  } catch (error) {
    fs.writeFileSync(
      path.join(output, "browser-results.json"),
      JSON.stringify({ results, error: error.stack, errors }, null, 2),
    );
    await page.screenshot({
      path: path.join(output, "browser-failure.png"),
      fullPage: true,
    });
    throw error;
  } finally {
    await browser.close();
  }
})().catch((error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exitCode = 1;
});
