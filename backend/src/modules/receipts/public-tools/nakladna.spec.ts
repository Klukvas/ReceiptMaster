import { PLAN_LIMITS } from "../../subscription/config/plans.config";
import { buildBuyer, buildSeller } from "../document-requisites";
import { DocumentType } from "../entities/receipt.entity";
import type { DocumentContext } from "../frozen-document";
import { DocumentRenderService } from "../services/document-render.service";
import { TemplateService } from "../services/template.service";
import { planBranding, withAttribution } from "../templates/attribution";
import { invoiceBody, nakladnaBody } from "./public-tools.fixtures";
import { toToolDocument } from "./tool-document";
import { toolRequestSchemaAt } from "./tool-request.schema";

const now = new Date("2026-12-16T12:00:00Z");
const schema = toolRequestSchemaAt(now);
const { seller, buyer } = nakladnaBody;

it("builds the Ukrainian primary waybill from base fields alone", () => {
  const doc = toToolDocument(schema.parse(nakladnaBody), now);
  expect(doc.config.documentLanguage).toBe("uk");
  expect(doc.config.templateId).toBe("standard");
  expect(doc.order.currency).toBe("UAH");
  expect(doc.context.request.type).toBe(DocumentType.WAYBILL);
  expect(doc.context.request.details).toStrictEqual({});
});

it.each([
  ["invoice", { invoice: {} }],
  ["act", { act: {} }],
  ["quote", { quote: {} }],
  ["currency", { currency: "USD" }],
  ["seller.swift", { seller: { ...seller, swift: "PBANUA2X" } }],
  ["seller.iban", { seller: { ...seller, iban: invoiceBody.seller.iban } }],
  ["seller.bankName", { seller: { ...seller, bankName: "" } }],
] as const)("rejects %s", (field, patch) => {
  const result = schema.safeParse({ ...nakladnaBody, ...patch });
  if (result.success) throw new Error("Expected invalid request");
  expect(result.error.issues[0].path.join(".")).toBe(field);
});

it("reports VAT, tool rules, date and totals in that order", () => {
  const result = schema.safeParse({
    ...nakladnaBody,
    seller: { ...seller, vatPayer: true },
    invoice: {},
    issueDate: "2020-01-01",
    items: [{ ...nakladnaBody.items[0], unitPriceCents: 0 }],
  });
  if (result.success) throw new Error("Expected invalid request");
  expect(result.error.issues.map((issue) => issue.path.join("."))).toEqual([
    "seller.vatId",
    "invoice",
    "issueDate",
    "items",
  ]);
});

it("matches the free product HTML except for the tool attribution", async () => {
  const service = new DocumentRenderService(
    new TemplateService(),
    undefined,
    undefined,
  );
  const body = {
    ...nakladnaBody,
    seller: {
      ...seller,
      name: "<b>Крамниця</b>",
      address: "Київ",
      signatoryName: "Петренко",
      signatoryPosition: "Директор",
    },
    buyer: { ...buyer, name: "<b>Покупець</b>" },
    items: [{ ...nakladnaBody.items[0], name: "<script>Товар</script>" }],
  };
  const { config, order, number, context, branding } = toToolDocument(
    schema.parse(body),
    now,
  );
  const product: DocumentContext = {
    request: { type: DocumentType.WAYBILL, details: {} },
    seller: buildSeller(config.company, {
      companyVatPayer: false,
      companySignatoryName: "Петренко",
      companySignatoryPosition: "Директор",
    }),
    buyer: buildBuyer({
      name: body.buyer.name,
      legal_name: body.buyer.name,
      legal_address: buyer.address,
      tax_id: buyer.taxId,
    }),
    defaultPaymentTermDays: null,
  };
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
  const rendered = await service.prepare(
    "user",
    config,
    order,
    number,
    undefined,
    product,
    undefined,
    now,
    planBranding(PLAN_LIMITS.free),
  );
  const line = withAttribution("", "uk", body.tool);
  expect(html).toContain(line);
  expect(html.replace(line, withAttribution("", "uk"))).toBe(rendered.html);
  const expected = [
    "Видаткова накладна",
    "Постачальник",
    "Покупець",
    "Київ",
    "12345678",
    "1234567890",
    "Вулиця покупця",
    "Найменування товару",
    "Од. вим.",
    "шт.",
    "Разом",
    "Без ПДВ",
    "Всього",
    "Сума прописом",
    "Відвантажив",
    "Отримав",
    "Підпис / М.П.",
    "Петренко",
    "Директор",
    "&lt;b&gt;Крамниця&lt;/b&gt;",
    "&lt;b&gt;Покупець&lt;/b&gt;",
    "&lt;script&gt;Товар&lt;/script&gt;",
    "Сформовано безкоштовним генератором ReceiptMaster.",
    "/tools/vydatkova-nakladna?utm_source=receiptmaster&amp;utm_medium=pdf&amp;utm_campaign=tool_nakladna",
  ];
  expect(expected.filter((text) => !html.includes(text))).toEqual([]);
  expect(html).not.toMatch(
    /Дякуємо за покупку!|Реквізити для оплати|Оригінал|<script>Товар/,
  );
});
