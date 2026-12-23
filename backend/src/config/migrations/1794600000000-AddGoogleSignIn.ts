import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Sign in with Google.
 *
 * - `users.google_sub`: the Google account's stable subject id; accounts are matched on it
 *   alone, never on the email. At most one account per Google account (partial unique index:
 *   any number of accounts have none).
 * - `users.password_set`: false for an account created through Google. `password` stays
 *   NOT NULL: such an account stores a bcrypt hash of random bytes nobody knows, so every
 *   password path keeps working unchanged and simply never matches. A password reset sets a
 *   real password and flips the flag.
 *
 * rm_app writes both columns through its table-level grants on `users`
 * (db/roles/03-grants.sql); `users` has no row security.
 *
 * Purely additive: older images ignore both columns (a Google-only account cannot sign in
 * with them, nothing else changes). `down` drops them, so Google links are lost.
 */
export class AddGoogleSignIn1794600000000 implements MigrationInterface {
  name = "AddGoogleSignIn1794600000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "google_sub" varchar(255) NULL,
        ADD COLUMN IF NOT EXISTS "password_set" boolean NOT NULL DEFAULT true
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_users_google_sub"
        ON "users" ("google_sub") WHERE "google_sub" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_users_google_sub"`);
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN IF EXISTS "password_set",
        DROP COLUMN IF EXISTS "google_sub"
    `);
  }
}
