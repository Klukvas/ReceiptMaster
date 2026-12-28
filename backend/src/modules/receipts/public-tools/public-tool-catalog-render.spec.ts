import { amountInWords } from "../../../common/utils/amount-in-words.util";
import { DocumentRenderService } from "../services/document-render.service";
import { TemplateService } from "../services/template.service";
import { toToolDocument } from "./tool-document";
import { toolRequestSchemaAt } from "./tool-request.schema";
import { chekBody, kpBody, fopBody } from "./public-tools.fixtures";

const service = new DocumentRenderService(
  new TemplateService(),
  undefined,
  undefined,
);
async function render(body: unknown) {
  const now = new Date("2026-12-16T12:00:00Z");
  const { config, order, number, context, branding } = toToolDocument(
    toolRequestSchemaAt(now).parse(body),
    now,
  );
  const { html } = await service.prepare(
    "",
    config,
    order,
    number,
    undefined,
    context,
    undefined,
    now,
    branding,
  );
  return html;
}

it("prints a non-fiscal receipt with the seller signature and no payment block", async () => {
  const html = await render(chekBody);
  for (const text of [
    "Товарний чек",
    "Не є фіскальним документом і не замінює розрахунковий документ РРО/ПРРО",
    "Всього",
    '<div class="doc-sign-heading">Продавець</div>',
    "utm_campaign=tool_chek",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("Реквізити для оплати");
  expect(html).not.toContain("М.П.");
});

it("prints quote validity, escaped terms and supplied signatory", async () => {
  const html = await render({
    ...kpBody,
    seller: {
      ...kpBody.seller,
      signatoryName: "Петренко",
      signatoryPosition: "Директор",
    },
    quote: { paymentTerms: "Оплата <b>", deliveryTerms: "Доставка <script>" },
  });
  for (const text of [
    "Комерційна пропозиція",
    "Комерційна пропозиція не є рахунком. Для оплати буде виставлено рахунок.",
    "Загальна вартість",
    "Пропозиція дійсна до",
    "30 грудня 2026",
    "Оплата &lt;b&gt;",
    "Доставка &lt;script&gt;",
    "Петренко",
    "Директор",
    "utm_campaign=tool_kp",
  ])
    expect(html).toContain(text);
});

it.each([
  ["USD", "$1,250.50"],
  ["EUR", "€1,250.50"],
])("renders the English %s invoice", async (currency, money) => {
  const html = await render({
    ...fopBody,
    currency,
    invoice: { paymentTermDays: 7 },
    seller: { ...fopBody.seller, bankName: "Bank & Co" },
  });
  expect(html.match(/PBANUA2X/g)).toHaveLength(1);
  for (const text of [
    "Invoice",
    "Supplier",
    "Payer",
    money,
    amountInWords(125050, currency, "en"),
    "No VAT",
    "Not a VAT payer",
    "Beneficiary",
    fopBody.seller.iban,
    "Bank &amp; Co, SWIFT/BIC: PBANUA2X",
    "VAT not applicable",
    "Pay by",
    "December 23, 2026",
    "Generated with the free ReceiptMaster generator. ReceiptMaster does not verify the seller's identity or payment details. Confirm bank details with the seller through a trusted channel before paying.",
    "Made with ReceiptMaster",
    "/tools/invoice-fop?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=tool_invoice_fop",
  ])
    expect(html).toContain(text);
});
