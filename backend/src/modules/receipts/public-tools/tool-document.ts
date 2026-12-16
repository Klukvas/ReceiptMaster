import { legacyConfig } from "../../settings/document-config";
import { UserSettings } from "../../settings/entities/user-settings.entity";
import { buildBuyer, buildSeller } from "../document-requisites";
import { DocumentType } from "../entities/receipt.entity";
import { DocumentContext, issueDateIn } from "../frozen-document";
import { FrozenOrder } from "../services/document-render.service";
import { PlanBranding } from "../templates/attribution";
import { ToolRequest } from "./tool-request.schema";

export function toToolDocument(request: ToolRequest, now = new Date()) {
  const { seller, buyer, act, invoice, tool, number } = request;
  const config = legacyConfig({
    templateLanguage: "uk",
    companyName: seller.name,
    companyIban: seller.iban,
    companyTaxId: seller.taxId,
    companyAddress: seller.address,
  } as UserSettings);
  const issueDate =
    request.issueDate ?? issueDateIn(now, config.formatting.timeZone);
  const items = request.items.map(({ name, qty, unitPriceCents }) => ({
    product_name: name,
    qty,
    unit_price_cents: unitPriceCents,
    line_total_cents: qty * unitPriceCents,
  }));
  const total = items.reduce((sum, item) => sum + item.line_total_cents, 0);
  const order: FrozenOrder = {
    id: "",
    currency: "UAH",
    subtotal_cents: total,
    total_cents: total,
    created_at: issueDate + "T12:00:00Z",
    recipient: { name: buyer.name, address: buyer.address },
    items,
  };
  const frozenBuyer = buildBuyer({
    name: buyer.name,
    legal_name: buyer.name,
    legal_address: buyer.address,
    tax_id: buyer.taxId,
  });
  const context: DocumentContext = {
    seller: buildSeller(config.company, {
      companyBankName: seller.bankName,
      companyVatPayer: seller.vatPayer,
      companyVatId: seller.vatId,
      companySignatoryName: seller.signatoryName,
      companySignatoryPosition: seller.signatoryPosition,
    }),
    buyer: frozenBuyer,
    defaultPaymentTermDays: null,
    request: {
      type:
        tool === "rakhunok-na-oplatu" ? DocumentType.INVOICE : DocumentType.ACT,
      details: invoice ?? {
        contractRef: act?.contractRef,
        period:
          act?.periodFrom && act.periodTo
            ? { from: act.periodFrom, to: act.periodTo }
            : undefined,
      },
      carryOver: { buyer: frozenBuyer, issueDate },
    },
  };
  const branding: PlanBranding = {
    allowsLogo: false,
    allowsSignoff: false,
    hasAttribution: true,
    toolDocument: tool,
  };
  return { config, order, context, number, now, branding };
}
