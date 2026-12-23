import { amountInWords } from "../../../common/utils/amount-in-words.util";
import { DocumentRenderService } from "../services/document-render.service";
import { TemplateService } from "../services/template.service";
import { PlaywrightPdfGenerator } from "../services/playwright-pdf-generator.service";
import { formatDocumentDate } from "../../../common/utils/document-formatting.util";
import { toToolDocument } from "./tool-document";
import { toolRequestSchema } from "./tool-request.schema";
import { actBody, fopBody, invoiceBody } from "./public-tools.fixtures";

const generatePdf = jest.fn().mockResolvedValue(Buffer.from("%PDF"));
const service = new DocumentRenderService(
  new TemplateService(),
  { generatePdf } as unknown as PlaywrightPdfGenerator,
  undefined,
);
async function prepare(body: unknown) {
  const { config, order, number, context, now, branding } = toToolDocument(
    toolRequestSchema.parse(body),
  );
  return service.prepare(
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
}

it("prints the issue date, actual generation time, buyer, Ukrainian money and amount in words", async () => {
  jest
    .useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] })
    .setSystemTime(new Date("2026-12-16T15:34:11Z"));
  try {
    const { html, snapshot } = await prepare({
      ...invoiceBody,
      issueDate: "2026-12-10",
      invoice: { paymentTermDays: 3 },
    });
    expect(snapshot.document).toMatchObject({
      issueDate: "2026-12-10",
      details: { dueDate: "2026-12-13" },
    });
    expect(html).toContain("10.12.2026");
    expect(html).toContain(
      formatDocumentDate(new Date(), "uk", snapshot.config.formatting),
    );
    expect(html).not.toMatch(/\b(?:AM|PM)\b/);
    expect(html).toMatch(/1[\s\u00a0]250,50/);
    for (const text of [
      invoiceBody.buyer.name,
      invoiceBody.buyer.address,
      amountInWords(125050, "UAH", "uk"),
      "Без ПДВ",
      "/tools/rakhunok-na-oplatu?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=tool_rakhunok",
    ])
      expect(html).toContain(text);
    await service.render(html, snapshot);
    expect(generatePdf).toHaveBeenCalledWith(
      html,
      expect.objectContaining({ format: "A4" }),
    );
  } finally {
    jest.useRealTimers();
  }
});
it("renders VAT included and the standard act completion text", async () => {
  const { html } = await prepare({
    ...actBody,
    seller: { ...actBody.seller, vatPayer: true, vatId: "123456789012" },
  });
  for (const text of [
    "Сума без ПДВ",
    "У тому числі ПДВ (20%)",
    "208,42",
    "Роботи виконано в повному обсязі",
    "utm_campaign=tool_akt",
  ])
    expect(html).toContain(text);
});
it.each([invoiceBody, actBody])(
  "escapes free-text fields for $tool",
  async (body) => {
    const marker =
      '<script>X</script><img src=x onerror=X>{{constructor}}"><a href=javascript:X>';
    const text = (field: string) => field + marker;
    const { html } = await prepare({
      ...body,
      seller: {
        ...body.seller,
        name: text("seller"),
        address: text("sellerAddress"),
        bankName: text("bank"),
        signatoryName: text("signature"),
        signatoryPosition: text("position"),
      },
      buyer: { name: text("buyer"), address: text("buyerAddress") },
      items: [{ ...body.items[0], name: text("item") }],
      ...(body.tool === actBody.tool
        ? { act: { contractRef: text("contract") } }
        : {}),
    });
    for (const field of [
      "seller",
      "sellerAddress",
      "buyer",
      "buyerAddress",
      "item",
      ...(body.tool === actBody.tool
        ? ["signature", "position", "contract"]
        : ["bank"]),
    ])
      expect(html).toContain(field + "&lt;script&gt;X&lt;/script&gt;&lt;img");
    expect(html).not.toContain("<script>X");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<a href=javascript:X>");
  },
);
it("prints the NBU payment QR on the hryvnia invoice tool", async () => {
  const { html } = await prepare(invoiceBody);
  expect(html).toMatch(
    /<img class="doc-qr-image" src="data:image\/svg\+xml;base64,[A-Za-z0-9+/]+(?:&#x3D;)*" alt="QR-код для оплати">/,
  );
  expect(html).toContain("Скануйте для оплати");
});
it.each(["USD", "EUR"] as const)(
  "prints no payment QR on the %s invoice-fop tool",
  async (currency) => {
    const { html } = await prepare({ ...fopBody, currency });
    expect(html).toContain(fopBody.seller.name);
    expect(html).not.toContain("doc-qr");
    expect(html).not.toContain("data:image/svg+xml");
  },
);
it("prints no payment QR on the act tool", async () => {
  const { html } = await prepare(actBody);
  expect(html).not.toContain("doc-qr");
});
