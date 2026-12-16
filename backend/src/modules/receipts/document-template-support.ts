import { ApiErrors } from "../../common/errors/ApiError";
import type { DocumentRequest } from "./frozen-document";
import { blockSpecFor, GeneratableDocumentType } from "./document-types";
import { DocumentType } from "./entities/receipt.entity";
import { getTemplateCapabilities } from "./templates/metadata";

/**
 * Only styles that carry the document blocks (`layout.allowedStyles`) may render a typed
 * document; on top of that, a style that prints no amounts cannot carry amounts and an
 * invoice needs a style that can show the seller's IBAN. Checked before a number is allocated.
 */
export function assertTemplateSupportsDocument(
  source:
    | DocumentRequest
    | Exclude<GeneratableDocumentType, DocumentType.WAYBILL>,
  templateId: string,
): void {
  const request =
    typeof source === "string" ? { type: source, details: {} } : source;
  const { type } = request;
  const spec = blockSpecFor(request);
  if (spec.layout && !spec.layout.allowedStyles.includes(templateId))
    throw ApiErrors.DOCUMENT_TEMPLATE_UNSUPPORTED(type, templateId);
  const caps = getTemplateCapabilities(templateId);
  const needsIban = spec.requiredSeller.includes("iban");
  if (
    (spec.requiresMoney && !caps.money) ||
    (needsIban && !caps.companyFields.includes("companyIban"))
  )
    throw ApiErrors.DOCUMENT_TEMPLATE_UNSUPPORTED(type, templateId);
}
