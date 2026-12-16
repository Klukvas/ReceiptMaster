import { toToolDocument } from "./tool-document";
import { toolRequestSchema } from "./tool-request.schema";
import { invoiceBody } from "./public-tools.fixtures";

it("builds the standard Ukrainian document from validated requisites and server totals", () => {
  const now = new Date("2026-12-31T22:30:00Z");
  const result = toToolDocument(toolRequestSchema.parse(invoiceBody), now);
  expect(result).toMatchObject({
    config: { templateId: "standard", documentLanguage: "uk" },
    number: "1",
    now,
    order: {
      currency: "UAH",
      total_cents: 125050,
      subtotal_cents: 125050,
      items: [{ line_total_cents: 125050 }],
    },
    context: {
      seller: { taxIdKind: "edrpou", iban: "UA213223130000026007233566001" },
      buyer: {
        legalName: "Покупець",
        legalAddress: "Вулиця покупця",
        taxIdKind: "rnokpp",
      },
      request: { carryOver: { issueDate: "2027-01-01" } },
    },
    branding: {
      allowsLogo: false,
      allowsSignoff: false,
      hasAttribution: true,
      toolDocument: "rakhunok-na-oplatu",
    },
  });
});
