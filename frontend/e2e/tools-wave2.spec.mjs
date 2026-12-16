import { VALID_IBAN } from "./support/document-mocks.mjs";
import assert from "node:assert/strict";
import { Results } from "./support/runner.mjs";
import {
  BASE_URL,
  createState,
  installApiMocks,
  launchBrowser,
} from "./support/harness.mjs";

export async function run() {
  const results = new Results("free tools wave 2");
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const page = await context.newPage();
    await installApiMocks(page, createState(), { signedIn: false });
    let body;
    await page.route("**/public/tools/documents", async (route) => {
      assert.equal(route.request().method(), "POST");
      assert.equal(route.request().headers().authorization, undefined);
      body = route.request().postDataJSON();
      return route.fulfill({
        contentType: "application/pdf",
        body: Buffer.from("%PDF-1.4\n%%EOF"),
      });
    });
    const field = (name) => page.locator('[name="' + name + '"]');
    const visitForm = async (slug, vat = 1) => {
      await page.goto(BASE_URL + "/tools/" + slug + "?amount=555&vat=" + vat);
      await page.waitForFunction(
        () => document.querySelector('[name="issueDate"]')?.value,
      );
    };
    const openForm = async (slug) => {
      await visitForm(slug);
      assert.equal(await field("items.0.price").inputValue(), "");
      assert.equal(await field("seller.signatoryName").count(), 0);
      assert.equal(await field("seller.signatoryPosition").count(), 0);
      assert.equal(
        await page.locator('form input[type="checkbox"]:checked').count(),
        0,
      );
      await field("seller.name").fill("FOP Test");
      await field("seller.taxId").fill("1234567890");
      await field("items.0.name").fill("Design");
      await field("items.0.price").fill("1250.50");
    };
    const download = async (prefix) => {
      const [file] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Завантажити PDF" }).click(),
      ]);
      assert.equal(file.suggestedFilename(), prefix + "-1.pdf");
    };
    await openForm("tovarnyi-chek");
    const issueDate = await field("issueDate").inputValue();
    await download("chek");
    assert.deepEqual(body, {
      tool: "tovarnyi-chek",
      issueDate,
      seller: { name: "FOP Test", taxId: "1234567890", vatPayer: false },
      buyer: { name: "Роздрібний покупець" },
      items: [{ name: "Design", qty: 1, unitPriceCents: 125050 }],
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    results.pass(
      "receipt default buyer, strict request and mobile PDF download",
    );
    await openForm("vydatkova-nakladna");
    for (const key of ["seller.iban", "seller.bankName", "seller.swift", "currency",
      "invoice.paymentTermDays", "quote.validUntil", "act.contractRef"])
      assert.equal(await field(key).count(), 0);
    await field("buyer.name").fill("Крамниця");
    await field("items.0.name").fill("Лампа");
    await download("nakladna");
    assert.deepEqual(body, {
      tool: "vydatkova-nakladna",
      issueDate: await field("issueDate").inputValue(),
      seller: { name: "FOP Test", taxId: "1234567890", vatPayer: false },
      buyer: { name: "Крамниця" },
      items: [{ name: "Лампа", qty: 1, unitPriceCents: 125050 }],
    });
    assert.equal(
      await page.getByRole("link", { name: /Видаткові накладні із замовлень/ }).first().getAttribute("href"),
      "/tools/vydatkova-nakladna?auth=register",
    );
    results.pass("waybill base fields, PDF download and registration link");
    await openForm("komertsiyna-propozytsiya");
    await field("buyer.name").fill("Клієнт");
    const quote = {
      validUntil: await field("issueDate").inputValue(),
      paymentTerms: "50% авансу",
      deliveryTerms: "Самовивіз",
    };
    for (const [key, value] of Object.entries(quote))
      await field("quote." + key).fill(value);
    await download("kp");
    assert.equal(body.tool, "komertsiyna-propozytsiya");
    assert.deepEqual(body.quote, quote);
    assert.equal(body.act, undefined);
    assert.equal(body.invoice, undefined);
    results.pass("quote dates and terms");
    const vatPayer = page.getByLabel("Платник ПДВ", { exact: true });
    await visitForm("akt-vykonanykh-robit");
    assert.equal(await field("items.0.price").inputValue(), "");
    assert.equal(await vatPayer.isChecked(), false);
    await visitForm("rakhunok-na-oplatu", 0);
    assert.equal(await field("items.0.price").inputValue(), "5,55");
    assert.equal(await vatPayer.isChecked(), false);
    results.pass(
      "act ignores query values and invoice honors amount with vat=0",
    );
    await page.goto(BASE_URL + "/tools/kalkulyator-pdv");
    const amount = page.locator(".tool-card input");
    const output = page.locator(".tool-card output");
    const link = page.getByRole("link", { name: "Рахунок на цю суму" });
    await amount.fill("600");
    assert.match(
      await output.innerText(),
      /Без ПДВ: 500,00 грн\s+ПДВ \(20%\): 100,00 грн\s+З ПДВ: 600,00 грн/,
    );
    await amount.fill("0,03");
    assert.match(
      await output.innerText(),
      /Без ПДВ: 0,02 грн\s+ПДВ \(20%\): 0,01 грн\s+З ПДВ: 0,03 грн/,
    );
    assert.equal(
      await link.getAttribute("href"),
      "/tools/rakhunok-na-oplatu?amount=3&vat=1",
    );
    const rate = page.getByLabel("Ставка ПДВ");
    for (const mode of ["included", "added"]) {
      await page.getByLabel("Розрахунок").selectOption(mode);
      await rate.selectOption("20");
      for (const value of ["0", "1,234"]) {
        await amount.fill(value);
        assert.equal(await link.count(), 0, mode + " at 20% with " + value);
      }
      await amount.fill("0,25");
      for (const value of ["7", "14"]) {
        await rate.selectOption(value);
        assert.equal(await link.count(), 0, mode + " at " + value + "%");
      }
    }
    assert.match(
      await output.innerText(),
      /ПДВ \(14%\): 0,04 грн\s+З ПДВ: 0,29 грн/,
    );
    results.pass("VAT rounds half up and limits invoice links in both modes");
    await rate.selectOption("20");
    await amount.fill("1000000000");
    assert.equal(await link.count(), 0);
    await amount.fill("1000");
    await page.getByRole("button", { name: "Копіювати" }).click();
    await page.getByText("Скопійовано.", { exact: true }).waitFor();
    assert.match(
      await page.evaluate(() => navigator.clipboard.readText()),
      /Двісті гривень 00 копійок/,
    );
    assert.equal(
      await link.getAttribute("href"),
      "/tools/rakhunok-na-oplatu?amount=120000&vat=1",
    );
    await link.click();
    await page.waitForFunction(
      () =>
        document.querySelector('[name="items.0.price"]')?.value === "1200,00",
    );
    assert.ok(await vatPayer.isChecked());
    results.pass(
      "VAT split, copy, limits and gross invoice handoff with VAT selected",
    );
    await openForm("invoice-fop");
    assert.equal(await field("buyer.taxId").count(), 0);
    assert.equal(await page.locator('form input[type="checkbox"]').count(), 0);
    const total = page.locator("form output");
    const currency = field("currency");
    assert.deepEqual(await currency.locator("option").allTextContents(), [
      "USD",
      "EUR",
    ]);
    assert.equal(await page.getByLabel("Ціна, USD").inputValue(), "1250.50");
    assert.match(
      await total.innerText(),
      /1250,50 USD.*One thousand.*dollars 50 cents/,
    );
    await currency.selectOption("EUR");
    assert.equal(await page.getByLabel("Ціна, EUR").inputValue(), "1250.50");
    assert.match(await total.innerText(), /1250,50 EUR.*euros 50 cents/);
    await field("seller.iban").fill(VALID_IBAN);
    await field("seller.bankName").fill("Test Bank");
    await field("seller.swift").fill("pbanua2x");
    await field("seller.address").fill("Kyiv, Ukraine");
    await field("buyer.name").fill("Customer GmbH");
    await field("buyer.address").fill("Berlin, Germany");
    await field("invoice.paymentTermDays").fill("14");
    await download("invoice");
    assert.equal(body.tool, "invoice-fop");
    assert.equal(body.currency, "EUR");
    assert.equal(body.items[0].unitPriceCents, 125050);
    assert.equal(body.seller.swift, "PBANUA2X");
    assert.equal(body.seller.vatPayer, false);
    assert.equal(body.invoice.paymentTermDays, 14);
    assert.ok(!("taxId" in body.buyer));
    results.pass(
      "foreign invoice uses English totals, selected currency and UA SWIFT",
    );
  } finally {
    await browser.close();
  }
  return results;
}
