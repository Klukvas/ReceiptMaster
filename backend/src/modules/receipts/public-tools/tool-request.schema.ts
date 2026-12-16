import { z } from "zod";
import {
  inferTaxIdKind,
  isValidUaIban,
  normalizeIban,
  isValidVatId,
  MAX_RAW_IBAN_LENGTH,
} from "../../../common/utils/ua-requisites.util";
import { DEFAULT_DOCUMENT_TIME_ZONE } from "../../settings/document-config";
import { isRealCalendarDate, quoteDetailsSchema } from "../document-schemas";
import { DocumentType } from "../entities/receipt.entity";
import {
  addDaysToDate,
  issueDateIn,
  QUOTE_MAX_VALIDITY_DAYS,
} from "../frozen-document";
import { PUBLIC_TOOLS, ToolDocument } from "./tool-catalog";

const tools = Object.keys(PUBLIC_TOOLS) as [ToolDocument, ...ToolDocument[]];
const MAX_CENTS = 100_000_000_000;
const unsafe = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u;
const numberPattern = /^[\p{L}\p{N} ._\/№-]+$/u;

// Keep the wire types available to OpenAPI. Its schemas describe JSON before preprocessing.
function requestShape(
  string: <T extends z.ZodTypeAny>(
    field: T,
    rawMax?: number,
  ) => z.ZodType<z.output<T>>,
) {
  const name = string(z.string().min(1).max(200));
  const taxId = string(
    z
      .string()
      .max(10)
      .refine((v) => inferTaxIdKind(v) !== null),
  );
  const date = string(z.string().length(10).refine(isRealCalendarDate));
  const optionalText = (max: number) => string(z.string().max(max)).optional();
  return z
    .object({
      tool: string(z.enum(tools)),
      currency: string(z.enum(["USD", "EUR"])).optional(),
      number: string(
        z
          .string()
          .min(1)
          .max(30)
          .refine((v) => numberPattern.test(v)),
      ).default("1"),
      issueDate: date.optional(),
      seller: z
        .object({
          name,
          taxId,
          address: optionalText(300),
          iban: string(
            z
              .string()
              .max(MAX_RAW_IBAN_LENGTH)
              .refine((v) => isValidUaIban(normalizeIban(v))),
            MAX_RAW_IBAN_LENGTH,
          ).optional(),
          bankName: optionalText(200),
          swift: string(
            z.string().regex(/^[A-Z]{4}UA[A-Z0-9]{2}([A-Z0-9]{3})?$/),
          ).optional(),
          vatPayer: z.boolean(),
          vatId: string(z.string().max(12).refine(isValidVatId)).optional(),
          signatoryName: optionalText(100),
          signatoryPosition: optionalText(100),
        })
        .strict(),
      buyer: z
        .object({ name, taxId: taxId.optional(), address: optionalText(300) })
        .strict(),
      items: z
        .array(
          z
            .object({
              name,
              qty: z.number().int().min(1).max(1_000_000),
              unitPriceCents: z.number().int().min(0).max(MAX_CENTS),
            })
            .strict(),
        )
        .min(1)
        .max(30),
      invoice: z
        .object({
          paymentTermDays: z.number().int().min(1).max(365).optional(),
        })
        .strict()
        .optional(),
      act: z
        .object({
          contractRef: optionalText(200),
          periodFrom: date.optional(),
          periodTo: date.optional(),
        })
        .strict()
        .optional(),
      quote: z
        .object({
          validUntil: date.optional(),
          paymentTerms: string(
            quoteDetailsSchema.shape.paymentTerms.unwrap(),
          ).optional(),
          deliveryTerms: string(
            quoteDetailsSchema.shape.deliveryTerms.unwrap(),
          ).optional(),
        })
        .strict()
        .optional(),
      website: string(z.literal("")).optional(),
    })
    .strict();
}

export const publicToolWireSchema = requestShape((field) => field);
const sanitizedRequest = requestShape((field, rawMax) =>
  z.preprocess((value) => {
    if (typeof value !== "string") return value;
    if ((rawMax !== undefined && value.length > rawMax) || unsafe.test(value))
      return null;
    return value.trim();
  }, field),
);
export type ToolRequest = z.infer<typeof sanitizedRequest>;
type Invalid = (...path: (string | number)[]) => void;
type Rule = (request: ToolRequest, invalid: Invalid, issue: string) => void;

const rules: Record<ToolDocument, Rule> = {
  "rakhunok-na-oplatu": ({ seller, act }, invalid) => {
    if (!seller.iban) invalid("seller", "iban");
    if (act) invalid("act");
  },
  "akt-vykonanykh-robit": ({ seller, invoice, act }, invalid) => {
    if (!seller.signatoryName) invalid("seller", "signatoryName");
    if (!seller.signatoryPosition) invalid("seller", "signatoryPosition");
    if (invoice) invalid("invoice");
    if (act?.periodFrom && !act.periodTo) invalid("act", "periodTo");
    if (act?.periodTo && !act.periodFrom) invalid("act", "periodFrom");
    if (act?.periodFrom && act.periodTo && act.periodFrom > act.periodTo)
      invalid("act", "periodTo");
  },
  "invoice-fop": ({ seller, buyer, currency, act }, invalid) => {
    if (!currency) invalid("currency");
    if (!seller.iban) invalid("seller", "iban");
    const bank = seller.bankName;
    const compact = bank?.replace(/[\s.-]/g, "") ?? "";
    if (
      !bank ||
      bank.length > 120 ||
      !/^[\p{L}\p{N} .,&'"()\/-]+$/u.test(bank) ||
      (compact.match(/\p{Nd}/gu)?.length ?? 0) >= 6 ||
      /[A-Z]{2}\d{2}[A-Z0-9]{10,}/i.test(compact)
    )
      invalid("seller", "bankName");
    if (!seller.swift) invalid("seller", "swift");
    if (!seller.address) invalid("seller", "address");
    if (!buyer.address) invalid("buyer", "address");
    if (seller.vatPayer) invalid("seller", "vatPayer");
    if (seller.vatId !== undefined) invalid("seller", "vatId");
    if (buyer.taxId !== undefined) invalid("buyer", "taxId");
    if (act) invalid("act");
  },
  "vydatkova-nakladna": (request, invalid) => {
    rejectInvoiceAndAct(request, invalid);
    if (request.seller.iban !== undefined) invalid("seller", "iban");
    if (request.seller.bankName !== undefined) invalid("seller", "bankName");
  },
  "tovarnyi-chek": rejectInvoiceAndAct,
  "komertsiyna-propozytsiya": (request, invalid, issue) => {
    rejectInvoiceAndAct(request, invalid);
    const until = request.quote?.validUntil;
    if (
      until &&
      isRealCalendarDate(issue) &&
      (until < issue || until > addDaysToDate(issue, QUOTE_MAX_VALIDITY_DAYS))
    )
      invalid("quote", "validUntil");
  },
};

function rejectInvoiceAndAct({ invoice, act }: ToolRequest, invalid: Invalid) {
  if (invoice) invalid("invoice");
  if (act) invalid("act");
}

export function toolRequestSchemaAt(now?: Date) {
  return sanitizedRequest.superRefine((request, ctx) => {
    const invalid: Invalid = (...path) =>
      ctx.addIssue({ code: "custom", path, message: "Invalid document field" });
    const { seller, tool, issueDate, items } = request;
    const today = issueDateIn(now ?? new Date(), DEFAULT_DOCUMENT_TIME_ZONE);
    if (!PUBLIC_TOOLS[tool].foreign && seller.vatPayer && !seller.vatId)
      invalid("seller", "vatId");
    rules[tool](request, invalid, issueDate ?? today);
    if (PUBLIC_TOOLS[tool].type !== DocumentType.QUOTE && request.quote)
      invalid("quote");
    if (!PUBLIC_TOOLS[tool].foreign) {
      if (request.currency) invalid("currency");
      if (seller.swift) invalid("seller", "swift");
    }
    if (
      issueDate &&
      (issueDate < addDaysToDate(today, -90) ||
        issueDate > addDaysToDate(today, 31))
    )
      invalid("issueDate");
    validateTotals(items, invalid);
  });
}
export const toolRequestSchema = toolRequestSchemaAt();

function validateTotals(items: ToolRequest["items"], invalid: Invalid) {
  let total = 0;
  for (const [index, item] of items.entries()) {
    const line = item.qty * item.unitPriceCents;
    if (!Number.isSafeInteger(line) || line > MAX_CENTS)
      invalid("items", index, "unitPriceCents");
    total += line;
  }
  if (total <= 0 || total > MAX_CENTS || !Number.isSafeInteger(total))
    invalid("items");
}
