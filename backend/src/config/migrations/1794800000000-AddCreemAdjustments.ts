import { MigrationInterface, QueryRunner } from "typeorm";

export class AddCreemAdjustments1794800000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE user_subscriptions
        ADD COLUMN creem_transaction_id varchar(255),
        ADD COLUMN creem_paid_at timestamptz
    `);
    await runner.query(`
      CREATE TABLE creem_adjustments (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        kind text NOT NULL CHECK (kind IN ('refund', 'dispute')),
        provider_object_id text NOT NULL,
        transaction_id text NOT NULL,
        subscription_id text,
        subscription_canceled boolean NOT NULL DEFAULT false,
        transaction_paid_at timestamptz,
        transaction_period_start timestamptz,
        transaction_period_end timestamptz,
        user_subscription_id uuid,
        amount int NOT NULL,
        amount_paid int,
        currency text NOT NULL,
        provider_created_at timestamptz,
        resolved_lost_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (kind, provider_object_id)
      )
    `);
    await runner.query(`
      CREATE INDEX idx_creem_adjustments_transaction ON creem_adjustments (transaction_id)
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query("LOCK TABLE creem_adjustments IN ACCESS EXCLUSIVE MODE");
    const rows = await runner.query("SELECT 1 FROM creem_adjustments LIMIT 1");
    if (rows.length)
      throw new Error("Refusing to drop populated creem_adjustments");
    await runner.query("DROP TABLE creem_adjustments");
    await runner.query(`
      ALTER TABLE user_subscriptions
        DROP COLUMN creem_transaction_id,
        DROP COLUMN creem_paid_at
    `);
  }
}
