import { MigrationInterface, QueryRunner } from "typeorm";

const TENANT = "NULLIF(current_setting('app.current_user_id', true), '')::uuid";

/**
 * Lifecycle service emails (trial ending, failed payment).
 *
 * - `users.lifecycle_email_opt_out_at`: set when the account switches trial reminders off (the
 *   unsubscribe link or the Profile toggle); a failed-payment email is sent regardless.
 * - `users.email_locale`: the language account emails are written in; NULL falls back to the
 *   mailer default. Set from the registration language.
 * - `email_deliveries`: one row per (account, kind, period). The scan inserts it with
 *   `ON CONFLICT DO NOTHING` before sending, so an email goes out at most once per period even
 *   if two scans overlap. `dedupe_key` holds a period key only (a date), never message content.
 *
 * The table is tenant-owned under ENABLE + FORCE row security with the NULLIF policy form, so
 * the runtime role (rm_app) can claim or release a row only inside that account's tenant
 * context. rm_app gets its table rights from rm_owner's default privileges
 * (db/roles/03-grants.sql); a restore re-runs that script. Users are deleted with their rows.
 *
 * Additive: older images ignore the columns and the table. `down` drops both, so opt-outs and
 * the delivery log are lost: not for production rollback.
 */
export class AddEmailPreferences1794500000000 implements MigrationInterface {
  name = "AddEmailPreferences1794500000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "lifecycle_email_opt_out_at" timestamptz NULL,
        ADD COLUMN "email_locale" varchar(2) NULL
          CONSTRAINT "CHK_users_email_locale" CHECK ("email_locale" IN ('uk', 'ru', 'en'))
    `);

    await queryRunner.query(`
      CREATE TABLE "email_deliveries" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
        "kind" varchar(32) NOT NULL,
        "dedupe_key" varchar(64) NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_email_deliveries_user_kind_key" UNIQUE ("user_id", "kind", "dedupe_key")
      )
    `);
    await queryRunner.query(
      `ALTER TABLE "email_deliveries" ENABLE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(
      `ALTER TABLE "email_deliveries" FORCE ROW LEVEL SECURITY`,
    );
    await queryRunner.query(`
      CREATE POLICY tenant_isolation ON "email_deliveries"
        USING ("user_id" = ${TENANT})
        WITH CHECK ("user_id" = ${TENANT})
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "email_deliveries"`);
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN IF EXISTS "email_locale",
        DROP COLUMN IF EXISTS "lifecycle_email_opt_out_at"
    `);
  }
}
