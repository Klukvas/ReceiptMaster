import { TemplateService, ReceiptTemplate } from "./template.service";
import { Order } from "../../orders/entities/order.entity";
import { OrderItem } from "../../orders/entities/order-item.entity";
import { Recipient } from "../../recipients/entities/recipient.entity";
import { DEFAULT_RECEIPT_TITLE } from "../templates/translations/defaults";
import { getTemplateMetadata } from "../templates/metadata";
import { DOCUMENT_LABELS } from "../templates/translations/document-labels";
import type { DocumentView } from "./document-view";

const order = Object.assign(new Order(), {
  currency: "UAH",
  created_at: new Date("2026-10-14T12:34:00Z"),
  subtotal_cents: 0,
  total_cents: 0,
  recipient: Object.assign(new Recipient(), { name: "Recipient" }),
  items: [
    Object.assign(new OrderItem(), {
      product_name: "Product",
      qty: 2,
      unit_price_cents: 0,
      line_total_cents: 0,
    }),
  ],
});
const styles = Object.values(ReceiptTemplate);

describe("Real receipt templates", () => {
  const service = new TemplateService();
  beforeAll(async () => {
    await service.ready;
  });

  it.each(styles)(
    "%s retains independent custom footer fields",
    async (style) => {
      const data = service.prepareTemplateData(
        order,
        "TEST-123",
        { companyName: '<script>alert("test")</script>' },
        false,
        undefined,
        "CUSTOM TITLE",
        "uk",
        undefined,
        "SUBTITLE ONLY",
      );
      const html = await service.renderTemplate(style, data);
      expect(html).toContain("SUBTITLE ONLY");
      expect(html).toContain("CUSTOM TITLE");
      expect(html).toContain("TEST-123");
      expect(html).toContain(data.orderDate);
      expect(html).not.toContain('<script>alert("test")</script>');
      expect(html).not.toContain("{{");
    },
  );

  it.each(["en", "ru", "uk"])(
    "renders localised specialised defaults in %s",
    async (language) => {
      const data = service.prepareTemplateData(
        order,
        "TEST-123",
        { companyName: "Company" },
        false,
        undefined,
        DEFAULT_RECEIPT_TITLE[language],
        language,
      );
      for (const [style, key] of [
        [ReceiptTemplate.DELIVERY, "deliveryNote"],
        [ReceiptTemplate.PROFORMA, "proformaInvoice"],
      ] as const) {
        const html = await service.renderTemplate(style, data);
        expect(html).toContain(`<html lang="${language}">`);
        expect(html).toContain(data.translations[key]);
        expect(data.hasCustomReceiptTitle).toBe(false);
        const custom = await service.renderTemplate(style, {
          ...data,
          receiptTitle: "Invoice",
          hasCustomReceiptTitle: true,
        });
        expect(custom).toContain(">Invoice</div>");
      }
    },
  );

  it("waits for shared translations/fonts even when data was prepared immediately", async () => {
    const fresh = new TemplateService();
    const data = fresh.prepareTemplateData(
      order,
      "TEST-123",
      { companyName: "Company" },
      false,
      undefined,
      undefined,
      "uk",
    );
    const html = await fresh.renderTemplate(ReceiptTemplate.DELIVERY, data);
    expect(html).toContain("Накладна на відвантаження");
    expect(html).toContain("Отримав");
    expect(html).toMatch(/data:font\/ttf;base64,[A-Za-z0-9+/=]{100}/);
  });

  it.each([
    ReceiptTemplate.MODERN,
    ReceiptTemplate.VINTAGE,
    ReceiptTemplate.ELEGANT,
  ])("%s has no unsupported tax/unit column", async (style) => {
    const data = service.prepareTemplateData(order, "TEST-123", {
      companyName: "Company",
    });
    const html = await service.renderTemplate(style, data);
    expect(html).not.toMatch(/<(?:td|th) class="col-(?:tax|unit)">/);
  });

  describe("payment QR in the typed-document styles", () => {
    const typedStyles = [
      ReceiptTemplate.STANDARD,
      ReceiptTemplate.CLASSIC,
      ReceiptTemplate.MINIMAL,
      ReceiptTemplate.CORPORATE,
    ];
    const withPayment = (qr?: string) => ({
      ...service.prepareTemplateData(order, "TEST-123", {
        companyName: "Company",
      }),
      document: {
        labels: DOCUMENT_LABELS.uk,
        seller: { name: "ТОВ Продавець" },
        buyer: { name: "Покупець" },
        payment: {
          recipient: "ТОВ Продавець",
          iban: "UA21 3223 1300 0002 6007 2335 6600 1",
          bank: "",
          purpose: "Оплата",
          ...(qr ? { qr } : {}),
        },
        itemUnit: "шт.",
        signatures: { seller: { heading: "Виписав(ла)" }, caption: "Підпис" },
      } as unknown as DocumentView,
    });

    it.each(typedStyles)(
      "%s prints the QR once, with its alt text and caption",
      async (style) => {
        const html = await service.renderTemplate(
          style,
          withPayment("data:image/svg+xml;base64,QUJD"),
        );
        expect(
          html.split(
            '<img class="doc-qr-image" src="data:image/svg+xml;base64,QUJD" alt="QR-код для оплати">',
          ).length - 1,
        ).toBe(1);
        expect(html).toContain(
          '<figcaption class="doc-qr-caption">Скануйте для оплати</figcaption>',
        );
        expect(html).toContain(".doc-qr { float: right; width: 46.5mm;");
      },
    );

    it.each(typedStyles)(
      "%s prints no QR markup or styles without one",
      async (style) => {
        const html = await service.renderTemplate(style, withPayment());
        expect(html).toContain("doc-payment");
        expect(html).not.toContain("doc-qr");
      },
    );

    it("escapes the image source like any other value", async () => {
      const html = await service.renderTemplate(
        ReceiptTemplate.STANDARD,
        withPayment('x" onerror="alert(1)'),
      );
      expect(html).not.toContain('onerror="alert(1)"');
      expect(html).toContain("x&quot; onerror&#x3D;&quot;alert(1)");
    });
  });

  it("metadata advertises only supported static PDF features", () => {
    expect(getTemplateMetadata("modern")?.features.join(" ")).not.toMatch(
      /QR/i,
    );
    expect(getTemplateMetadata("wave")?.features.join(" ")).not.toMatch(
      /Аним/i,
    );
    expect(getTemplateMetadata("thermal")?.pdfOptions).toMatchObject({
      width: "80mm",
      contentBasedHeight: true,
    });
  });
});
