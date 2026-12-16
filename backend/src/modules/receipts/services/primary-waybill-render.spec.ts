import { legacyConfig } from "../../settings/document-config";
import { UserSettings } from "../../settings/entities/user-settings.entity";
import { buildBuyer, buildSeller } from "../document-requisites";
import { DocumentLanguage } from "../document-types";
import { DocumentType } from "../entities/receipt.entity";
import type { DocumentRequest } from "../frozen-document";
import { DocumentRenderService, FrozenOrder } from "./document-render.service";
import { TemplateService } from "./template.service";

const order: FrozenOrder = {
  id: "order-1",
  currency: "UAH",
  subtotal_cents: 12000,
  total_cents: 12000,
  created_at: "2026-10-10T12:34:00.000Z",
  recipient: {
    name: "Покупець",
    address: "Львів",
    email: "private@example.test",
    phone: "+380501234567",
  },
  items: [
    {
      product_name: "<script>item</script>",
      qty: 1,
      unit_price_cents: 12000,
      line_total_cents: 12000,
    },
  ],
};

describe("primary waybill HTML", () => {
  const renders = new DocumentRenderService(
    new TemplateService(),
    undefined,
    undefined,
  );
  const render = (templateId: string, language: DocumentLanguage = "uk") => {
    const config = legacyConfig({ templateLanguage: language } as UserSettings);
    config.templateId = templateId;
    config.visibility.recipientEmail = true;
    config.visibility.recipientPhone = true;
    config.company.companyName = "Продавець";
    config.company.companyTaxId = "12345678";
    const request: DocumentRequest = {
      type: DocumentType.WAYBILL,
      details: {},
      carryOver: {
        issueDate: "2026-10-15",
        buyer: buildBuyer({ name: "<script>buyer</script>" }),
      },
    };
    return renders.prepare(
      "u",
      config,
      order,
      "N-123",
      undefined,
      {
        request,
        seller: buildSeller(config.company, {}),
        buyer: request.carryOver.buyer,
        defaultPaymentTermDays: null,
      },
      {
        signature: { assetId: "sig", bytes: Buffer.from("signature") },
        stamp: { assetId: "seal", bytes: Buffer.from("stamp") },
      },
      new Date("2026-10-16T09:30:00Z"),
    );
  };

  it.each(["standard", "classic", "minimal", "corporate"])(
    "prints the primary blocks in %s",
    async (style) => {
      const { html, snapshot } = await render(style);
      expect(snapshot.publicProjection.companyInfo.receiptTitle).toBe(
        "Видаткова накладна",
      );
      expect(snapshot.document.details).toEqual({});
      const expected = [
        "Видаткова накладна",
        "N-123",
        "15 жовтня 2026 р.",
        "Найменування товару",
        "Од. вим.",
        "шт.",
        "Сума прописом",
        "Відвантажив",
        "Отримав",
        "Підпис / М.П.",
        'class="doc-sign-image"',
        'class="doc-stamp"',
        "&lt;script&gt;buyer&lt;/script&gt;",
        "&lt;script&gt;item&lt;/script&gt;",
      ];
      expect(expected.filter((text) => !html.includes(text))).toEqual([]);
      expect(html).not.toContain(order.recipient.email);
      expect(html).not.toContain(order.recipient.phone);
      expect(html).not.toMatch(
        /15 жовтня 2026 р\.[, ]+\d\d:|10 жовтня 2026|Дякуємо за покупку!|Реквізити для оплати|Оригінал|class="signoff"|<script>(buyer|item)/,
      );
    },
  );

  it.each([
    ["ru", "Расходная накладная", "Отпустил"],
    ["en", "Delivery Note", "Released by"],
  ] as const)(
    "localizes the %s heading",
    async (language, title, signature) => {
      const { html } = await render("standard", language);
      expect(html).toContain(title);
      expect(html).toContain(signature);
    },
  );

  it.each(["delivery", "thermal"])("refuses %s", async (style) => {
    await expect(render(style)).rejects.toMatchObject({
      errorCode: "DOCUMENT_TEMPLATE_UNSUPPORTED",
    });
  });
});
