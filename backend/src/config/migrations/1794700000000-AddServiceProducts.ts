import { MigrationInterface, QueryRunner } from "typeorm";

const columns = [
  ["products", "kind"],
  ["order_items", "kind"],
  ["user_settings", "business_mode"],
] as const;

export class AddServiceProducts1794700000000 implements MigrationInterface {
  name = "AddServiceProducts1794700000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // All historical rows are goods, even those with no stock or purchase cost.
    for (const [table, column] of columns) {
      await queryRunner.query(
        `ALTER TABLE "${table}" ADD COLUMN "${column}" text NOT NULL DEFAULT 'goods'
           CONSTRAINT "CHK_${table}_${column}" CHECK ("${column}" IN ('goods', 'service'))`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!queryRunner.isTransactionActive) {
      throw new Error("Reverting AddServiceProducts requires a transaction");
    }
    // Fence writes until every check and DROP has completed. Raw queries include
    // soft-deleted products and lines of deleted orders.
    await queryRunner.query(
      'LOCK TABLE "products", "order_items", "user_settings" IN ACCESS EXCLUSIVE MODE',
    );
    for (const [table, column] of columns) {
      const [{ filtered }] = await queryRunner.query(
        `SELECT row_security_active('"${table}"') AS filtered`,
      );
      if (filtered) {
        throw new Error(`Cannot revert: row security filters ${table}`);
      }
      const [{ in_use }] = await queryRunner.query(
        `SELECT EXISTS (SELECT 1 FROM "${table}" WHERE "${column}" <> 'goods') AS in_use`,
      );
      if (in_use) {
        throw new Error(
          `Cannot revert: ${table}.${column} contains service data`,
        );
      }
    }
    for (const [table, column] of columns) {
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "${column}"`);
    }
  }
}
