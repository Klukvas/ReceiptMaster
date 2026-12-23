import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The own 14-day Start trial. The column alone grants it (the effective plan reads it), so an
 * older image ignores it and its trial accounts read as free. The partial index serves the
 * daily grant count and the "trial ends soon" scan, which only ever look at granted rows.
 */
export class AddStartTrial1794400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "user_subscriptions" ADD COLUMN IF NOT EXISTS "trial_ends_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_user_subscriptions_trial_ends_at" ON "user_subscriptions" ("trial_ends_at") WHERE "trial_ends_at" IS NOT NULL`,
    );
  }

  /** Active trials are lost: those accounts read as free again. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_user_subscriptions_trial_ends_at"`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_subscriptions" DROP COLUMN IF EXISTS "trial_ends_at"`,
    );
  }
}
