import type { EntityManager } from "typeorm";
import { isPrimaryWaybill } from "./document-types";
import { DocumentType } from "./entities/receipt.entity";

/**
 * A plan keeps a number of generated documents of each type (`documentsRetainedPerType`);
 * generating one more retires the oldest of the same type. Counted per type so that an
 * invoice, an act and a waybill for the same order do not push each other out.
 *
 * - `delete`: the row goes, with its PDF, number and public link.
 * - `purge`: only the file and the public link go; the row stays as a record.
 */
export type RetentionAction = "delete" | "purge";

/**
 * Types whose row must outlive the limit. Deleting an invoice or act would free its
 * one-per-order slot, so the same order could be invoiced twice under another number; a
 * return note is the record behind the quantities counted on the order lines.
 */
const RECORD_KEPT_TYPES: ReadonlySet<DocumentType> = new Set([
  DocumentType.INVOICE,
  DocumentType.ACT,
  DocumentType.RETURN_NOTE,
]);

export function retentionAction(type: DocumentType): RetentionAction {
  return RECORD_KEPT_TYPES.has(type) ? "purge" : "delete";
}

/** The two forms share a cap. Read only the presence bit, without loading the snapshot. */
export async function waybillRetentionAction(
  manager: EntityManager,
  userId: string,
  id: string,
): Promise<RetentionAction | null> {
  const [snapshot] = await manager.query(
    `SELECT active_snapshot ? $1 AS document FROM receipts
     WHERE id = $2 AND user_id = $3 AND document_type = $4 AND content_purged_at IS NULL`,
    ["document", id, userId, DocumentType.WAYBILL],
  );
  if (!snapshot) return null;
  return isPrimaryWaybill(snapshot) ? "purge" : "delete";
}
