import { AddCreemAdjustments1794800000000 } from "../src/config/migrations/1794800000000-AddCreemAdjustments";
import {
  AUDIT_CLUSTER,
  describeIsolatedPostgres,
} from "./helpers/isolated-postgres";
import { openMigratedAppDatabase } from "./helpers/migrated-app-database";
import { RestrictedAppDatabase } from "./helpers/restricted-app-database";
import { userId } from "./helpers/creem-events";

describeIsolatedPostgres(
  "Creem adjustments migration",
  AUDIT_CLUSTER,
  (connection) => {
    let db: RestrictedAppDatabase;
    const migration = new AddCreemAdjustments1794800000000();
    beforeAll(async () => {
      db = await openMigratedAppDatabase(connection, "creem_migration");
    });
    afterAll(async () => db?.close());

    it("preserves existing subscriptions and refuses a populated rollback", async () => {
      await db.admin.transaction(async (tx) => {
        await migration.down(tx.queryRunner);
        await tx.query(
          "INSERT INTO users (id, email, password) VALUES ($1, $2, 'fixture')",
          [userId, "user@example.test"],
        );
        await tx.query(
          "INSERT INTO user_subscriptions(user_id, plan, creem_subscription_id) VALUES ($1, 'business', 'sub_old')",
          [userId],
        );
        await migration.up(tx.queryRunner);
      });

      expect(
        await db.app.query(
          "SELECT * FROM user_subscriptions WHERE user_id = $1",
          [userId],
        ),
      ).toEqual([
        expect.objectContaining({
          user_id: userId,
          plan: "business",
          creem_subscription_id: "sub_old",
          creem_transaction_id: null,
          creem_paid_at: null,
        }),
      ]);
      await db.app.query(
        `INSERT INTO creem_adjustments (kind, provider_object_id, transaction_id, amount, currency)
       VALUES ('refund', 'ref_first', 'tran_first', 100, 'EUR')`,
      );
      await expect(
        db.admin.transaction((tx) => migration.down(tx.queryRunner)),
      ).rejects.toThrow("Refusing to drop populated creem_adjustments");
      expect(
        await db.app.query("SELECT * FROM creem_adjustments"),
      ).toHaveLength(1);
    });
  },
);
