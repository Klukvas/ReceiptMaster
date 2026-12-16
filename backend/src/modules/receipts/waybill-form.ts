import { EntityManager, Not } from "typeorm";
import { ApiErrors } from "../../common/errors/ApiError";
import { GeneratableDocumentType, isPrimaryWaybill } from "./document-types";
import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "./entities/receipt.entity";
import type { DocumentDetailsInput, DocumentRequest } from "./frozen-document";
import type { ReceiptSnapshotService } from "./services/receipt-snapshot.service";

export type GenerationOptions = { source?: "generic" | "legacy" };

type FormContext = GenerationOptions & {
  userId: string;
  orderId: string;
  type: GeneratableDocumentType;
  details?: DocumentDetailsInput;
  snapshots: Pick<ReceiptSnapshotService, "internal">;
};

/** Generic creation requests a specific form. Legacy retries follow the frozen one. */
export function resolveGenerationForm({
  userId,
  orderId,
  type,
  details,
  source = "generic",
  snapshots,
}: FormContext) {
  const waybill = type === DocumentType.WAYBILL;
  const requested =
    waybill && source === "generic" ? (details?.form ?? "standard") : undefined;
  const slot = {
    order_id: orderId,
    user_id: userId,
    document_type: type,
    ...(requested ? {} : { status: Not(ReceiptStatus.VOID) }),
  };

  async function checkPrior(row: Receipt | null, manager?: EntityManager) {
    if (!row || !requested) return;
    if (row.status === ReceiptStatus.VOID)
      throw ApiErrors.RECEIPT_ALREADY_EXISTS(orderId);
    const frozen = await snapshots.internal(row.id, userId, manager);
    if (frozen.status === ReceiptStatus.VOID)
      throw ApiErrors.RECEIPT_ALREADY_EXISTS(orderId);
    if (
      isPrimaryWaybill(frozen.pending_snapshot ?? frozen.active_snapshot) !==
      (requested === "primary")
    )
      throw ApiErrors.WAYBILL_FORM_CONFLICT(orderId);
    return frozen;
  }

  function request(previous?: Receipt): DocumentRequest | undefined {
    const first = previous?.pending_snapshot ?? previous?.active_snapshot;
    if (waybill && requested !== "primary" && !isPrimaryWaybill(first)) return;
    const frozen = first?.document;
    return {
      type,
      details: waybill ? {} : (details ?? {}),
      carryOver: frozen
        ? { buyer: frozen.buyer, issueDate: frozen.issueDate }
        : undefined,
    };
  }

  return { slot, checkPrior, request };
}
