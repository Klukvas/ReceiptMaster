import { z } from "zod";
import {
  inferTaxIdKind,
  isValidUaIban,
  normalizeIban,
  isValidVatId,
  MAX_RAW_IBAN_LENGTH,
} from "../../../common/utils/ua-requisites.util";
import { DEFAULT_DOCUMENT_TIME_ZONE } from "../../settings/document-config";
import { isRealCalendarDate } from "../document-schemas";
import { addDaysToDate, issueDateIn } from "../frozen-document";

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
      tool: string(z.enum(["rakhunok-na-oplatu", "akt-vykonanykh-robit"])),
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
      website: string(z.literal("")).optional(),
    })
    .strict();
}

export const publicToolWireSchema = requestShape((field) => field);
export const toolRequestSchema = requestShape((field, rawMax) =>
  z.preprocess((value) => {
    if (typeof value !== "string") return value;
    if ((rawMax !== undefined && value.length > rawMax) || unsafe.test(value))
      return null;
    return value.trim();
  }, field),
).superRefine((request, ctx) => {
  const invalid = (...path: (string | number)[]) =>
    ctx.addIssue({ code: "custom", path, message: "Invalid document field" });
  const { seller, act, invoice, issueDate, items } = request;
  if (seller.vatPayer && !seller.vatId) invalid("seller", "vatId");
  if (request.tool === "rakhunok-na-oplatu") {
    if (!seller.iban) invalid("seller", "iban");
    if (act) invalid("act");
  } else {
    if (!seller.signatoryName) invalid("seller", "signatoryName");
    if (!seller.signatoryPosition) invalid("seller", "signatoryPosition");
    if (invoice) invalid("invoice");
    if (act?.periodFrom && !act.periodTo) invalid("act", "periodTo");
    if (act?.periodTo && !act.periodFrom) invalid("act", "periodFrom");
    if (act?.periodFrom && act.periodTo && act.periodFrom > act.periodTo)
      invalid("act", "periodTo");
  }
  if (issueDate) {
    const today = issueDateIn(new Date(), DEFAULT_DOCUMENT_TIME_ZONE);
    if (
      issueDate < addDaysToDate(today, -90) ||
      issueDate > addDaysToDate(today, 31)
    )
      invalid("issueDate");
  }
  let total = 0;
  for (const [index, item] of items.entries()) {
    const line = item.qty * item.unitPriceCents;
    if (!Number.isSafeInteger(line) || line > MAX_CENTS)
      invalid("items", index, "unitPriceCents");
    total += line;
  }
  if (total <= 0 || total > MAX_CENTS || !Number.isSafeInteger(total))
    invalid("items");
});
export type ToolRequest = z.infer<typeof toolRequestSchema>;
