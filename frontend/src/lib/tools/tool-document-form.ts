import {
  type FormProfile,
  profiles,
  SWIFT_PATTERN,
  currencies,
} from "./tool-form-profiles";
import {
  inferTaxIdKind,
  isValidUaIban,
  normalizeIban,
  isValidVatId,
} from "../ua-requisites";
import { MAX_CENTS, parseHryvniaInput } from "./money-input";
import type { DocumentTool } from "./tool-registry";

export interface LineInput {
  name: string;
  qty: string;
  price: string;
}
export type Row = LineInput & { id: number };
export const emptyRow: Row = { id: 0, name: "", qty: "1", price: "" };

export interface ToolForm {
  fields: Record<string, string>;
  items: LineInput[];
  vatPayer: boolean;
}
export type FieldErrors = Record<string, string>;

function validDate(value: string) {
  const ms = Date.parse(value + "T00:00:00Z");
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(ms) &&
    new Date(ms).toISOString().slice(0, 10) === value
  );
}

export function lineCents(item: LineInput) {
  const price = parseHryvniaInput(item.price);
  const qty = Number(item.qty);
  if (
    !/^\d+$/.test(item.qty) ||
    qty < 1 ||
    qty > 1e6 ||
    price === null ||
    price * qty > MAX_CENTS
  )
    return null;
  return price * qty;
}

export function serverFormField(field: string) {
  return field.replace(/^(items\.\d+)\.unitPriceCents$/, "$1.price");
}

function formFields(form: ToolForm) {
  const errors: FieldErrors = {};
  const text = (key: string, max: number, required = false) => {
    const raw = form.fields[key] ?? "";
    const value = raw.trim();
    if (required && !value) errors[key] = "Заповніть це поле.";
    else if (value.length > max || /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u.test(raw))
      errors[key] = "Перевірте довжину та символи в полі.";
    return value || undefined;
  };
  const taxId = (key: string, required = false) => {
    const value = text(key, 10, required);
    if (value && !inferTaxIdKind(value))
      errors[key] = "Введіть 8 цифр ЄДРПОУ або 10 цифр РНОКПП.";
    return value;
  };
  const date = (key: string) => {
    const value = text(key, 10);
    if (value && !validDate(value)) errors[key] = "Введіть календарну дату.";
    return value;
  };
  return { errors, text, taxId, date };
}

type Fields = ReturnType<typeof formFields>;

function documentHeader({ text, date, errors }: Fields, today: string) {
  const number = text("number", 30);
  if (number && !/^[\p{L}\p{N} ._/№-]+$/u.test(number))
    errors.number = "Перевірте символи в номері.";
  const issueDate = date("issueDate");
  const days = (Date.parse(issueDate ?? today) - Date.parse(today)) / 86400000;
  if (days < -90 || days > 31)
    errors.issueDate = "Оберіть дату від 90 днів тому до 31 дня наперед.";
  return { number, issueDate };
}

function paymentDetails(
  form: ToolForm,
  { text, errors }: Fields,
  { needsIban, showsBankDetails, isForeign }: FormProfile,
) {
  const ibanRaw = showsBankDetails ? text("seller.iban", 64, needsIban) : undefined;
  const iban = ibanRaw ? normalizeIban(ibanRaw) : undefined;
  if (iban && !isValidUaIban(iban))
    errors["seller.iban"] = "Перевірте український IBAN.";
  const bankName = showsBankDetails
    ? text("seller.bankName", isForeign ? 120 : 200, isForeign)
    : undefined;
  const swift = isForeign
    ? text("seller.swift", 11, true)?.toUpperCase()
    : undefined;
  const currency = isForeign
    ? currencies.find((code) => code === form.fields.currency?.trim())
    : undefined;
  if (isForeign) {
    const compact = bankName?.replace(/[\s.-]/g, "") ?? "";
    if (!currency) errors.currency = "Виберіть USD або EUR.";
    if (swift && !SWIFT_PATTERN.test(swift))
      errors["seller.swift"] =
        "Введіть SWIFT/BIC українського банку з 8 або 11 символів.";
    if (
      bankName &&
      (!/^[\p{L}\p{N} .,&'"()/-]+$/u.test(bankName) ||
        (compact.match(/\p{Nd}/gu)?.length ?? 0) >= 6 ||
        /[A-Z]{2}\d{2}[A-Z0-9]{10,}/i.test(compact))
    )
      errors["seller.bankName"] =
        "Вкажіть лише назву банку без номера рахунку та інших реквізитів.";
  }
  const vatPayer = !isForeign && form.vatPayer;
  const vatId = vatPayer ? text("seller.vatId", 12, true) : undefined;
  if (vatId && !isValidVatId(vatId))
    errors["seller.vatId"] = "Введіть 10 або 12 цифр ІПН.";
  return { currency, iban, bankName, swift, vatPayer, vatId };
}

function lineItems(form: ToolForm, errors: FieldErrors, isForeign: boolean) {
  const items = form.items.map((row, i) => {
    const key = "items." + i + ".";
    const name = row.name.trim();
    if (
      !name ||
      name.length > 200 ||
      /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u.test(row.name)
    )
      errors[key + "name"] = "Введіть назву до 200 символів.";
    const qty = Number(row.qty);
    if (!/^\d+$/.test(row.qty) || qty < 1 || qty > 1e6)
      errors[key + "qty"] = "Введіть цілу кількість від 1 до 1 000 000.";
    const unitPriceCents = parseHryvniaInput(row.price);
    if (unitPriceCents === null || qty * unitPriceCents > MAX_CENTS)
      errors[key + "price"] = "Перевірте ціну та суму рядка.";
    return { name, qty, unitPriceCents: unitPriceCents ?? 0 };
  });
  const total = items.reduce(
    (sum, item) => sum + item.qty * item.unitPriceCents,
    0,
  );
  if (!items.length || items.length > 30 || total <= 0 || total > MAX_CENTS)
    errors.items = isForeign
      ? "Додайте від 1 до 30 позицій із загальною сумою понад нуль і до 1 000 000 000."
      : "Додайте від 1 до 30 позицій на суму понад нуль і до мільярда гривень.";
  return items;
}

function documentTerms(
  { text, date, errors }: Fields,
  { hasInvoiceTerms, hasActDetails, hasQuote }: FormProfile,
  issueDate: string,
) {
  const term = hasInvoiceTerms ? text("invoice.paymentTermDays", 3) : undefined;
  if (term && (!/^\d+$/.test(term) || +term < 1 || +term > 365))
    errors["invoice.paymentTermDays"] = "Введіть від 1 до 365 днів.";
  const periodFrom = hasActDetails ? date("act.periodFrom") : undefined;
  const periodTo = hasActDetails ? date("act.periodTo") : undefined;
  if (periodFrom && !periodTo)
    errors["act.periodTo"] = "Вкажіть кінець періоду.";
  if (periodTo && !periodFrom)
    errors["act.periodFrom"] = "Вкажіть початок періоду.";
  if (periodFrom && periodTo && periodFrom > periodTo)
    errors["act.periodTo"] = "Кінець періоду має бути не раніше початку.";
  const validUntil = hasQuote ? date("quote.validUntil") : undefined;
  if (validUntil) {
    const duration =
      (Date.parse(validUntil) - Date.parse(issueDate)) / 86400000;
    if (duration < 0 || duration > 365)
      errors["quote.validUntil"] =
        "Оберіть дату від дня складання до 365 днів після нього.";
  }
  return { term, periodFrom, periodTo, validUntil };
}

function parties(
  { text, taxId }: Fields,
  { needsSignatory, isForeign }: FormProfile,
  { iban, bankName, swift, vatPayer, vatId }: ReturnType<typeof paymentDetails>,
) {
  return {
    seller: {
      name: text("seller.name", 200, true),
      taxId: taxId("seller.taxId", true),
      iban,
      bankName,
      swift,
      address: text("seller.address", 300, isForeign),
      vatPayer,
      vatId,
      signatoryName: needsSignatory
        ? text("seller.signatoryName", 100, true)
        : undefined,
      signatoryPosition: needsSignatory
        ? text("seller.signatoryPosition", 100, true)
        : undefined,
    },
    buyer: {
      name: text("buyer.name", 200, true),
      taxId: isForeign ? undefined : taxId("buyer.taxId"),
      address: text("buyer.address", 300, isForeign),
    },
  };
}

export function buildToolDocumentRequest(
  tool: DocumentTool,
  form: ToolForm,
  today: string,
) {
  const profile = profiles[tool];
  const fields = formFields(form);
  const { errors, text } = fields;
  const { number, issueDate } = documentHeader(fields, today);
  const payment = paymentDetails(form, fields, profile);
  const items = lineItems(form, errors, profile.isForeign);
  const { term, periodFrom, periodTo, validUntil } = documentTerms(
    fields,
    profile,
    issueDate ?? today,
  );
  const website = form.fields.website || undefined;
  if (website) errors.website = "Перевірте форму.";
  const request = {
    tool,
    currency: payment.currency,
    number,
    issueDate,
    website,
    ...parties(fields, profile, payment),
    items,
    invoice: term ? { paymentTermDays: Number(term) } : undefined,
    quote: profile.hasQuote
      ? {
          validUntil,
          paymentTerms: text("quote.paymentTerms", 300),
          deliveryTerms: text("quote.deliveryTerms", 300),
        }
      : undefined,
    act: !profile.hasActDetails
      ? undefined
      : { contractRef: text("act.contractRef", 200), periodFrom, periodTo },
  };
  return { errors, request };
}
