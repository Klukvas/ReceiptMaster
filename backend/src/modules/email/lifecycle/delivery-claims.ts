import type { DataSource } from "typeorm";
import { runWithTenant } from "../../../common/tenancy/tenant-context";
import type { LifecycleEmailKind } from "../email.types";

export interface DeliveryClaim {
  readonly userId: string;
  readonly kind: LifecycleEmailKind;
  readonly dedupeKey: string;
}

/**
 * Claims the right to send one email before it is sent. `email_deliveries` is FORCE RLS, so the
 * runtime role can only write it inside the account's tenant context. False when an earlier
 * run (or a concurrent one) already holds the claim.
 */
export async function claimDelivery(
  dataSource: DataSource,
  { userId, kind, dedupeKey }: DeliveryClaim,
): Promise<boolean> {
  const rows: unknown[] = await runWithTenant(userId, () =>
    dataSource.query(
      `INSERT INTO "email_deliveries" ("user_id", "kind", "dedupe_key")
       VALUES ($1, $2, $3)
       ON CONFLICT ("user_id", "kind", "dedupe_key") DO NOTHING
       RETURNING "id"`,
      [userId, kind, dedupeKey],
    ),
  );
  return rows.length > 0;
}

/** Gives a claim back after a send that may be retried, so the next run tries again. */
export async function releaseDelivery(
  dataSource: DataSource,
  { userId, kind, dedupeKey }: DeliveryClaim,
): Promise<void> {
  await runWithTenant(userId, () =>
    dataSource.query(
      `DELETE FROM "email_deliveries"
        WHERE "user_id" = $1 AND "kind" = $2 AND "dedupe_key" = $3`,
      [userId, kind, dedupeKey],
    ),
  );
}
