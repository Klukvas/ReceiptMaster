import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadTsModule } from "./support/transpile.mjs";
import { Results } from "./support/runner.mjs";
import { VALID_IBAN } from "./support/document-mocks.mjs";
import {
  BASE_URL,
  createState,
  enableBilling,
  installApiMocks,
  launchBrowser,
} from "./support/harness.mjs";

const load = (path, stubs) =>
  loadTsModule(fileURLToPath(new URL(path, import.meta.url)), stubs);
export function checkHelpers(results) {
  const front = load("../src/lib/amount-in-words.ts").amountInWords;
  const back = load(
    "../../backend/src/common/utils/amount-in-words.util.ts",
  ).amountInWords;
  const cases = [
    0, 1, 2, 5, 11, 12, 13, 14, 21, 101, 1000, 2000, 1000001,
  ].flatMap((n) => [n, n * 100]);
  cases.push(Number.MAX_SAFE_INTEGER);
  let seed = 913;
  for (let i = 0; i < 2000; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    cases.push(seed * 1048573);
  }
  for (const cents of cases)
    for (const currency of ["UAH", "USD", "EUR", "PLN", "GBP", "CHF"])
      for (const lang of ["uk", "ru", "en"]) {
        assert.equal(front(cents, currency, lang), back(cents, currency, lang));
      }
  for (const args of [
    [-1, "UAH", "uk"],
    [1.2, "USD", "en"],
    [Number.MAX_SAFE_INTEGER + 1, "EUR", "uk"],
    [0, "x", "uk"],
    [0, "UAH", "fr"],
  ]) {
    for (const fn of [front, back])
      assert.throws(() => fn(...args), RangeError);
  }
  results.pass(
    "amount-in-words matches the backend across currencies, languages, seeded amounts and invalid inputs",
  );
  const calculate = load("../src/lib/vat.ts").calculateVatBreakdown;
  const reference = load(
    "../../backend/src/common/utils/vat.util.ts",
  ).calculateVatBreakdown;
  for (const amount of cases) {
    for (const mode of ["none", "added", "included"]) {
      for (const rate of [0, 7, 14, 20, 7.5]) {
        const settings = { mode, rate };
        if (
          amount === Number.MAX_SAFE_INTEGER &&
          mode === "added" &&
          rate > 0
        ) {
          for (const fn of [calculate, reference])
            assert.throws(() => fn(amount, settings), RangeError);
        } else
          assert.deepEqual(
            calculate(amount, settings),
            reference(amount, settings),
          );
      }
    }
  }
  for (const [amount, rate, mode = "included"] of [
    [-1, 20],
    [1.1, 20],
    [Number.MAX_SAFE_INTEGER + 1, 20],
    [1, -1],
    [1, 101],
    [1, NaN],
    [1, 7.123],
    [1, 20, "invalid"],
  ])
    for (const fn of [calculate, reference])
      assert.throws(() => fn(amount, { rate, mode }), RangeError);
  results.pass("VAT modes, rounding and RangeErrors match the backend");
  const money = load("../src/lib/tools/money-input.ts");
  for (const [input, cents] of [
    ["0,29", 29],
    ["4.35", 435],
    ["1 250,50", 125050],
    ["1\u00a0250,50", 125050],
    ["1\u202f250,50", 125050],
    ["0", 0],
    ["1000000000", 1e11],
  ])
    assert.equal(money.parseHryvniaInput(input), cents);
  for (const input of [
    "",
    "-1",
    "1.250",
    "1,250.50",
    "1 25",
    "foo",
    "1e3",
    "1000000000,01",
  ])
    assert.equal(money.parseHryvniaInput(input), null);
  for (const raw of ["0", "000", "-1", "1.2", "1e3", "100000000001", null])
    assert.equal(money.priceFromQuery(raw), "");
  const { invoice, act, suma, relatedToolFor } = load(
    "../src/lib/tools/tool-registry.ts",
  );
  for (const tool of [invoice, act, suma])
    assert.equal(relatedToolFor(tool.relatedPosts[0]), tool);
  const { buildToolDocumentRequest, serverFormField } = load(
    "../src/lib/tools/tool-document-form.ts",
    {
      "./money-input": money,
      "./tool-form-profiles": load("../src/lib/tools/tool-form-profiles.ts"),
      "../ua-requisites": load("../src/lib/ua-requisites.ts"),
    },
  );
  const form = {
    fields: {
      "seller.name": "  ФОП Тест  ",
      "seller.taxId": "12345678",
      "buyer.name": "Замовник",
    },
    items: [{ name: "Послуга", qty: "2", price: "4.35" }],
    vatPayer: false,
  };
  const build = (slug) => buildToolDocumentRequest(slug, form, "2026-12-16");
  const { tools, receipt, quote } = load("../src/lib/tools/tool-registry.ts");
  assert.equal(tools.length, 8);
  for (const tool of tools)
    assert.equal(relatedToolFor(tool.relatedPosts[0])?.slug, tool.slug);
  assert.deepEqual(
    Object.fromEntries(
      tools.filter((t) => "filePrefix" in t).map((t) => [t.slug, t.filePrefix]),
    ),
    {
      "rakhunok-na-oplatu": "rakhunok",
      "akt-vykonanykh-robit": "akt",
      "vydatkova-nakladna": "nakladna",
      "invoice-fop": "invoice",
      "tovarnyi-chek": "chek",
      "komertsiyna-propozytsiya": "kp",
    },
  );
  const nakladna = buildToolDocumentRequest(
    "vydatkova-nakladna",
    {
      ...form,
      fields: {
        ...form.fields,
        "seller.iban": "ignored",
        "seller.bankName": "ignored",
        "seller.swift": "ignored",
        currency: "USD",
        "invoice.paymentTermDays": "7",
        "act.contractRef": "ignored",
        "quote.paymentTerms": "ignored",
      },
    },
    "2026-12-16",
  );
  assert.deepEqual(nakladna.errors, {});
  assert.deepEqual(JSON.parse(JSON.stringify(nakladna.request)), {
    tool: "vydatkova-nakladna",
    seller: { name: "ФОП Тест", taxId: "12345678", vatPayer: false },
    buyer: { name: "Замовник" },
    items: [{ name: "Послуга", qty: 2, unitPriceCents: 435 }],
  });
  assert.deepEqual(build(receipt.slug).errors, {});
  const checkQuote = (fields) =>
    buildToolDocumentRequest(
      quote.slug,
      {
        ...form,
        fields: { ...form.fields, issueDate: "2026-12-10", ...fields },
      },
      "2026-12-16",
    );
  for (const date of ["2026-12-10", "2027-12-10"])
    assert.deepEqual(checkQuote({ "quote.validUntil": date }).errors, {});
  for (const date of ["2026-12-09", "2027-12-11", "2027-02-29"])
    assert.ok(
      checkQuote({ "quote.validUntil": date }).errors["quote.validUntil"],
    );
  for (const key of ["quote.paymentTerms", "quote.deliveryTerms"]) {
    assert.deepEqual(checkQuote({ [key]: "x".repeat(300) }).errors, {});
    for (const value of ["x".repeat(301), "x\u202ey", "x\u200by"])
      assert.ok(checkQuote({ [key]: value }).errors[key]);
  }
  const foreign = (patch = {}) =>
    buildToolDocumentRequest(
      "invoice-fop",
      {
        ...form,
        vatPayer: true,
        fields: {
          ...form.fields,
          currency: "USD",
          "seller.bankName": "Test Bank",
          "seller.iban": VALID_IBAN,
          "seller.address": "Kyiv",
          "buyer.address": "Berlin",
          "seller.swift": " pbanua2x ",
          "buyer.taxId": "foreign",
          "seller.vatId": "invalid",
          ...patch,
        },
      },
      "2026-12-16",
    );
  assert.deepEqual(foreign().errors, {});
  const usd = JSON.parse(JSON.stringify(foreign().request));
  assert.equal(usd.currency, "USD");
  assert.equal(usd.seller.swift, "PBANUA2X");
  assert.equal(usd.seller.vatPayer, false);
  assert.ok(!("taxId" in usd.buyer) && !("vatId" in usd.seller));
  assert.deepEqual(
    foreign({ currency: "EUR", "seller.swift": "pbanua2xxxx" }).errors,
    {},
  );
  for (const key of [
    "seller.iban",
    "seller.address",
    "buyer.address",
    "seller.swift",
    "seller.bankName",
    "currency",
  ])
    assert.ok(foreign({ [key]: "" }).errors[key]);
  for (const value of ["GBP", "UAH"])
    assert.ok(foreign({ currency: value }).errors.currency);
  for (const value of [
    "PBANPL2X",
    "PBANUA2",
    "PBANUA2X\u200b",
    "PBANUA2X\u202e",
  ])
    assert.ok(foreign({ "seller.swift": value }).errors["seller.swift"]);
  for (const value of [
    "Bank: Test",
    "A".repeat(121),
    "Bank 12345678",
    "GB12abcdefghij",
    "UA21 3223 1300 0002 6007 2335 6600 1",
    "1234 5678 9012",
    "12.34.56-78",
    "UA21 ABCD-EF.GHIJ",
    "12a34b56",
  ])
    assert.ok(foreign({ "seller.bankName": value }).errors["seller.bankName"]);
  for (const value of ["JSC CB PrivatBank", "Raiffeisen Bank, Kyiv 01011"])
    assert.deepEqual(foreign({ "seller.bankName": value }).errors, {});
  results.pass("foreign currency, bank, SWIFT, addresses and VAT exclusions");
  results.pass("document prefixes, receipt and quote bounds");
  assert.ok(build(invoice.slug).errors["seller.iban"]);
  assert.ok(build(act.slug).errors["seller.signatoryName"]);
  assert.ok(build(act.slug).errors["seller.signatoryPosition"]);
  form.fields["seller.iban"] = VALID_IBAN;
  const result = build(invoice.slug);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(JSON.parse(JSON.stringify(result.request)), {
    tool: invoice.slug,
    seller: {
      name: "ФОП Тест",
      taxId: "12345678",
      iban: VALID_IBAN,
      vatPayer: false,
    },
    buyer: { name: "Замовник" },
    items: [{ name: "Послуга", qty: 2, unitPriceCents: 435 }],
  });
  form.vatPayer = true;
  assert.ok(build(invoice.slug).errors["seller.vatId"]);
  form.vatPayer = false;
  form.fields["seller.signatoryName"] = "Ірина";
  form.fields["seller.signatoryPosition"] = "Директор";
  form.fields["act.periodFrom"] = "2026-12-01";
  assert.ok(build(act.slug).errors["act.periodTo"]);
  form.fields["act.periodTo"] = "2026-11-30";
  assert.ok(build(act.slug).errors["act.periodTo"]);
  form.fields["act.periodTo"] = "2026-12-16";
  assert.deepEqual(build(act.slug).errors, {});
  for (const [key, value] of [
    ["number", "x!"],
    ["issueDate", "2026-02-30"],
    ["issueDate", "2025-12-16"],
    ["seller.iban", "UA12"],
    ["invoice.paymentTermDays", "366"],
    ["buyer.name", "xx\u202eyy"],
  ]) {
    const changed = { ...form, fields: { ...form.fields, [key]: value } };
    assert.ok(
      buildToolDocumentRequest(invoice.slug, changed, "2026-12-16").errors[key],
      key,
    );
  }
  for (const rows of [
    [],
    Array(31).fill(form.items[0]),
    [{ name: "A", qty: "1", price: "0" }],
    [{ name: "A", qty: "2", price: "1000000000" }],
  ]) {
    assert.ok(
      buildToolDocumentRequest(
        invoice.slug,
        { ...form, items: rows },
        "2026-12-16",
      ).errors.items,
    );
  }
  assert.equal(serverFormField("items.2.unitPriceCents"), "items.2.price");
  results.pass("money parsing, handoff, blog mapping and document contract");
}

export async function run() {
  const results = new Results("free tools");
  checkHelpers(results);
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    await installApiMocks(page, createState(), { signedIn: false });
    const field = (name) => page.locator(`input[name="${name}"]`);
    let status = 400;
    const requests = [];
    await page.route("**/public/tools/documents", async (route) => {
      assert.equal(route.request().method(), "POST");
      assert.equal(route.request().headers().authorization, undefined);
      requests.push(route.request().postDataJSON());
      if (status === 200)
        return route.fulfill({
          contentType: "application/pdf",
          headers: {
            "Content-Disposition": 'attachment; filename="tool-7.pdf"',
            // The dev server calls the API cross-origin; production is same-origin.
            "Access-Control-Expose-Headers": "Content-Disposition",
          },
          body: Buffer.from("%PDF-1.4\n%%EOF"),
        });
      return route.fulfill({
        status,
        json:
          status === 400
            ? { errorCode: "VALIDATION_ERROR", field: "seller.iban" }
            : { errorCode: "RATE_LIMITED", retryAfterSeconds: 1 },
      });
    });
    await page.goto(BASE_URL + "/tools/suma-propysom");
    await page.getByLabel("Сума у гривнях").fill("2,50");
    await page.getByRole("button", { name: "Копіювати" }).click();
    await page.getByText("Скопійовано.", { exact: true }).waitFor();
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      "Дві гривні 50 копійок",
    );
    await page.getByRole("link", { name: "Рахунок на цю суму" }).click();
    await page.waitForFunction(
      () => document.querySelector('[name="items.0.price"]')?.value === "2,50",
    );
    const populate = async () => {
      await field("seller.name").fill("Продавець");
      await field("seller.taxId").fill("12345678");
      await field("buyer.name").fill("Замовник");
      await field("items.0.name").fill("Послуга");
    };
    await populate();
    await field("seller.iban").fill(VALID_IBAN);
    const submit = page.getByRole("button", { name: "Завантажити PDF" });
    await submit.click();
    await page.locator('[name="seller.iban"][aria-invalid="true"]').waitFor();
    status = 429;
    await submit.click();
    await page.getByText("Сервер зайнятий. Спробуйте через 1 с.").waitFor();
    await page.waitForTimeout(1250);
    assert.equal(requests.length, 2);
    status = 200;
    const download = () =>
      Promise.all([page.waitForEvent("download"), submit.click()]).then(
        ([file]) => file,
      );
    assert.equal((await download()).suggestedFilename(), "tool-7.pdf");
    assert.deepEqual(requests.at(-1).items, [
      { name: "Послуга", qty: 1, unitPriceCents: 250 },
    ]);
    assert.equal(requests.at(-1).tool, "rakhunok-na-oplatu");
    await page.locator("form aside a").click();
    await page.getByRole("dialog").waitFor();
    results.pass(
      "copy, invoice handoff, field error, manual rate-limit recovery, PDF and registration",
    );
    await page.goto(BASE_URL + "/tools/akt-vykonanykh-robit");
    await populate();
    await field("items.0.price").fill("15");
    await field("seller.signatoryName").fill("Іван Коваль");
    await field("seller.signatoryPosition").fill("Директор");
    await field("act.contractRef").fill("Договір 4");
    await download();
    const body = requests.at(-1);
    assert.equal(body.tool, "akt-vykonanykh-robit");
    assert.deepEqual(body.act, { contractRef: "Договір 4" });
    assert.equal(body.invoice, undefined);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    results.pass("mobile act downloads with its own contract and fits 375px");

    await page.goto(BASE_URL + "/tools/invoice-fop");
    assert.equal(
      await page
        .getByRole("link", { name: "Інвойс + акт щомісяця в 1 клік — зареєструйтеся" })
        .getAttribute("href"),
      "/tools/invoice-fop?auth=register",
    );
    results.pass("without billing the tool CTA keeps its label and plain registration");

    const billingContext = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const billingPage = await billingContext.newPage();
    await enableBilling(billingPage);
    const billingState = createState();
    billingState.handlers.push(async (route, { path }, json) => {
      if (path !== "/billing/config") return false;
      await json(route, { billingEnabled: true });
      return true;
    });
    await installApiMocks(billingPage, billingState, { signedIn: false });
    await billingPage.goto(BASE_URL + "/tools/invoice-fop");
    const trialCta = billingPage.getByRole("link", {
      name: "Збережіть реквізити — 14 днів Start безкоштовно",
    });
    assert.equal(
      await trialCta.getAttribute("href"),
      "/tools/invoice-fop?auth=register&plan=start",
    );
    await billingPage
      .getByText(
        "Без картки й автоматичного списання, один раз на людину; після 14 днів — тариф Free.",
      )
      .first()
      .waitFor();
    assert.equal(
      await billingPage
        .getByRole("link", { name: "Умови", exact: true })
        .first()
        .getAttribute("href"),
      "/uk/it-fop#trial",
    );
    await billingPage
      .getByRole("link", { name: "Інвойс і акт щомісяця для IT-ФОП" })
      .click();
    await billingPage.waitForURL("**/uk/it-fop");
    await billingPage
      .getByRole("heading", { level: 1, name: "Інвойс і акт щомісяця для IT-ФОП" })
      .waitFor();
    assert.equal(
      await billingPage
        .getByRole("link", { name: "Спробувати Start 14 днів безкоштовно" })
        .getAttribute("href"),
      "/uk/it-fop?auth=register&plan=start",
    );
    assert.equal(
      await billingPage.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await billingPage.getByRole("link", { name: /Потрібен лише один інвойс/ }).click();
    await billingPage.waitForURL("**/tools/invoice-fop");
    results.pass(
      "with billing the tool CTA offers the trial and invoice-fop and /uk/it-fop link both ways at 375px",
    );
    await billingContext.close();
  } finally {
    await browser.close();
  }
  return results;
}
