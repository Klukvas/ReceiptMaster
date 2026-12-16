import { EntityManager, IsNull } from "typeorm";
import type { RetentionAction } from "./document-retention";
import { isPrimaryWaybill } from "./document-types";
import { DocumentType, Receipt } from "./entities/receipt.entity";

export async function waybillRetentionAction(
  manager: EntityManager,
  userId: string,
  id: string,
): Promise<RetentionAction | null> {
  const row = await manager.findOne(Receipt, {
    select: ["id", "active_snapshot"],
    where: {
      id,
      user_id: userId,
      document_type: DocumentType.WAYBILL,
      content_purged_at: IsNull(),
    },
  });
  if (!row) return null;
  return isPrimaryWaybill(row.active_snapshot) ? "purge" : "delete";
}
