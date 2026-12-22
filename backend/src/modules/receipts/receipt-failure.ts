import { Logger } from "@nestjs/common";
import { DataSource, FindOptionsWhere } from "typeorm";
import { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity";
import {
  notifyOps,
  OpsAlertsService,
} from "../../common/ops-alerts/ops-alerts.service";
import {
  DocumentType,
  Receipt,
  ReceiptStatus,
} from "./entities/receipt.entity";
import {
  frozenReturnLines,
  releaseReturnNoteQuantities,
} from "./return-note-ledger";

// Both the artifact worker and outbox pass their Nest data source to this helper.
// Scope the binding to that source so separate application contexts stay isolated.
const alertsBySource = new WeakMap<DataSource, OpsAlertsService>();

export function registerReceiptAlerts(
  db: DataSource,
  alerts: OpsAlertsService,
) {
  alertsBySource.set(db, alerts);
}

/**
 * The one way a receipt is moved to a new state by a failure. A return note that leaves
 * PROCESSING for FAILED gives its reserved quantities back in the same transaction, and
 * only when this very UPDATE moved the row, so the release happens exactly once. Any
 * other change (a failed replacement of an issued document, any other type) is a plain
 * conditional update.
 */
export async function updateReceiptOnFailure(
  db: DataSource,
  logger: Logger,
  receipt: Pick<Receipt, "id" | "order_id" | "document_type">,
  where: FindOptionsWhere<Receipt> & { user_id: string },
  change: QueryDeepPartialEntity<Receipt>,
): Promise<boolean> {
  const releasesQuantities =
    receipt.document_type === DocumentType.RETURN_NOTE &&
    change.status === ReceiptStatus.FAILED &&
    where.status === ReceiptStatus.PROCESSING;
  const updated = releasesQuantities
    ? await db.transaction(async (manager) => {
        const result = await manager.update(Receipt, where, change);
        if (!result.affected) return false;
        // Read after the update, from whichever snapshot is still there: the failure keeps both.
        const row = await manager
          .getRepository(Receipt)
          .createQueryBuilder("r")
          .addSelect(["r.active_snapshot", "r.pending_snapshot"])
          .where("r.id = :id AND r.user_id = :userId", {
            id: receipt.id,
            userId: where.user_id,
          })
          .getOne();
        await releaseReturnNoteQuantities(
          manager,
          logger,
          {
            id: receipt.id,
            order_id: receipt.order_id,
            user_id: where.user_id,
          },
          row ? frozenReturnLines(row) : [],
          "failed",
        );
        return true;
      })
    : Boolean((await db.manager.update(Receipt, where, change)).affected);

  if (
    updated &&
    (change.status === ReceiptStatus.FAILED ||
      change.replacement_status === "failed")
  ) {
    notifyOps(alertsBySource.get(db), {
      category: "pdf_failed",
      id: receipt.id,
    });
  }
  return updated;
}
