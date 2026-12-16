import { TOOL_CAMPAIGNS } from "../templates/attribution";
import { PUBLIC_TOOLS } from "./tool-catalog";
import {
  publicToolWireSchema,
  toolRequestSchemaAt,
} from "./tool-request.schema";
import {
  actBody,
  invoiceBody,
  chekBody,
  kpBody,
  fopBody,
} from "./public-tools.fixtures";
import { toToolDocument } from "./tool-document";
import { buildFrozenDocument } from "../frozen-document";
import { toolFilename } from "./public-tools.controller";
import { z } from "zod";

const now = new Date("2026-12-31T22:30:00Z");
const schema = toolRequestSchemaAt(now);

it("keeps campaigns and the wire enum aligned with the catalogue", () => {
  const keys = Object.keys(PUBLIC_TOOLS).sort();
  expect(Object.keys(TOOL_CAMPAIGNS).sort()).toEqual(keys);
  const tool = publicToolWireSchema.shape.tool;
  if (!(tool instanceof z.ZodEnum)) throw new Error("Expected tool enum");
  expect([...tool.options].sort()).toEqual(keys);
});

it("sanitizes even a number that would fail request validation", () => {
  expect(toolFilename(chekBody.tool, 'a"\r\nX: y/../1')).toBe(
    "chek-a___X__y_.._1.pdf",
  );
});

function invalid(body: unknown, field: string) {
  const result = schema.safeParse(body);
  if (result.success) throw new Error("Expected invalid request");
  expect(result.error.issues[0].path.join(".")).toBe(field);
}

it.each([invoiceBody, actBody, chekBody])("rejects quote on $tool", (body) => {
  invalid({ ...body, quote: {} }, "quote");
});
it.each([chekBody, kpBody])("rejects unrelated details on $tool", (body) => {
  for (const key of ["invoice", "act"]) invalid({ ...body, [key]: {} }, key);
});
it.each([
  [{ validUntil: "2026-12-31" }, "quote.validUntil"],
  [{ validUntil: "2028-01-02" }, "quote.validUntil"],
  [{ paymentTerms: "x".repeat(301) }, "quote.paymentTerms"],
  [{ deliveryTerms: " " }, "quote.deliveryTerms"],
  [{ unknown: true }, "quote"],
] as const)("checks quote %j", (quote, field) =>
  invalid({ ...kpBody, quote }, field),
);

it.each([
  [invoiceBody, "invoice"],
  [actBody, "act"],
  [chekBody, "sales_receipt"],
  [kpBody, "quote"],
] as const)("maps %j to a Ukrainian %s", (body, type) => {
  const result = toToolDocument(schema.parse(body), now);
  expect(result.config.documentLanguage).toBe("uk");
  expect(result.order.currency).toBe("UAH");
  expect(result.context.request.type).toBe(type);
  if (type === "sales_receipt")
    expect(result.context.request.details).toStrictEqual({});
});

it.each([
  [undefined, "2027-01-15"],
  ["2027-01-01", "2027-01-01"],
  ["2028-01-01", "2028-01-01"],
])(
  "resolves validity %s against the same Kyiv issue date",
  (validUntil, expected) => {
    const quote = { ...kpBody.quote, validUntil };
    const { context, config } = toToolDocument(
      schema.parse({ ...kpBody, quote }),
      now,
    );
    expect(buildFrozenDocument(context, config, now).details).toMatchObject({
      ...quote,
      validUntil: expected,
    });
  },
);

it.each([chekBody, kpBody, actBody, invoiceBody])(
  "rejects foreign currency and SWIFT on $tool",
  (body) => {
    invalid({ ...body, currency: "USD" }, "currency");
    invalid(
      { ...body, seller: { ...body.seller, swift: "PBANUA2X" } },
      "seller.swift",
    );
  },
);

it.each(["USD", "EUR"])(
  "maps English %s invoices with one bank line",
  (currency) => {
    const result = toToolDocument(
      schema.parse({
        ...fopBody,
        currency,
        seller: { ...fopBody.seller, swift: " PBANUA2X " },
      }),
      now,
    );
    expect(result.config.documentLanguage).toBe("en");
    expect(result.order.currency).toBe(currency);
    expect(result.context.request.type).toBe("invoice");
    expect(result.context.seller.bankName).toBe(
      "PrivatBank, SWIFT/BIC: PBANUA2X",
    );
  },
);
it.each([
  [{ currency: undefined }, "currency"],
  [{ currency: "GBP" }, "currency"],
  [{ currency: "UAH" }, "currency"],
  [{ buyer: { name: "Buyer" } }, "buyer.address"],
  [{ buyer: { ...fopBody.buyer, taxId: "12345678" } }, "buyer.taxId"],
  [{ quote: {} }, "quote"],
  [{ act: {} }, "act"],
] as const)("rejects foreign invoice fields %j", (patch, field) =>
  invalid({ ...fopBody, ...patch }, field),
);

it.each([
  ["iban", undefined],
  ["swift", undefined],
  ["swift", "PBANUA2"],
  ["swift", "pbanua2x"],
  ["swift", "PBANUS2X"],
  ["bankName", undefined],
  ["bankName", " "],
  ["bankName", "X".repeat(121)],
  ["bankName", "Bank: X"],
  ["bankName", "Bank12345678"],
  ["bankName", "UA21 3223 1300 0002 6007 2335 6600 1"],
  ["bankName", "1234 5678 9012"],
  ["bankName", "12.34.56-78"],
  ["bankName", "UA21 ABCD-EF.GHIJ"],
  ["bankName", "12a34b56"],
  ["bankName", "Bank ua12abcdefghij"],
  ["address", undefined],
  ["address", " "],
  ["vatPayer", true],
  ["vatId", "1234567890"],
] as const)("rejects seller.%s = %s on foreign invoices", (key, value) =>
  invalid(
    { ...fopBody, seller: { ...fopBody.seller, [key]: value } },
    "seller." + key,
  ),
);

it.each(["JSC CB PrivatBank", "Raiffeisen Bank, Kyiv 01011"])(
  "accepts foreign invoice bank name %s",
  (bankName) => {
    schema.parse({ ...fopBody, seller: { ...fopBody.seller, bankName } });
  },
);

it("allows branch codes and preserves domestic bank rules", () => {
  schema.parse({
    ...fopBody,
    seller: {
      ...fopBody.seller,
      swift: "PBANUA2XXXX",
      bankName: "A".repeat(120),
    },
  });
  schema.parse({
    ...invoiceBody,
    seller: {
      ...invoiceBody.seller,
      bankName: "Bank: 12345678" + "A".repeat(180),
    },
  });
});
it.each(["\u202e", "\u200b"])(
  "rejects unsafe strings before trimming %j",
  (value) => {
    invalid(
      { ...kpBody, quote: { paymentTerms: value + "terms" } },
      "quote.paymentTerms",
    );
    invalid(
      { ...fopBody, seller: { ...fopBody.seller, swift: value + "PBANUA2X" } },
      "seller.swift",
    );
  },
);

it("reports a malformed issue date without doing calendar arithmetic on it", () => {
  invalid(
    { ...kpBody, issueDate: "0000-bad-x", quote: { validUntil: "2027-02-01" } },
    "issueDate",
  );
});
