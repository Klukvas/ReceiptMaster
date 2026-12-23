import { MigrationInterface, QueryRunner } from "typeorm";

export class AddSignupAttribution1794300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users"
        ADD COLUMN IF NOT EXISTS "signup_utm_source" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_utm_medium" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_utm_campaign" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_utm_content" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_utm_term" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_ref" VARCHAR(128),
        ADD COLUMN IF NOT EXISTS "signup_referrer_origin" VARCHAR(255),
        ADD COLUMN IF NOT EXISTS "signup_landing_path" VARCHAR(512)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("DROP VIEW IF EXISTS reporting.growth_funnel");
    await queryRunner.query(
      `ALTER TABLE "users"
        DROP COLUMN IF EXISTS "signup_utm_source",
        DROP COLUMN IF EXISTS "signup_utm_medium",
        DROP COLUMN IF EXISTS "signup_utm_campaign",
        DROP COLUMN IF EXISTS "signup_utm_content",
        DROP COLUMN IF EXISTS "signup_utm_term",
        DROP COLUMN IF EXISTS "signup_ref",
        DROP COLUMN IF EXISTS "signup_referrer_origin",
        DROP COLUMN IF EXISTS "signup_landing_path"`,
    );
  }
}
