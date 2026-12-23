import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { emitEmailLog } from "../email-log";
import { UnsubscribeTokens } from "./unsubscribe-token";

export interface EmailPreferences {
  /** True when trial reminders are switched off. Failed-payment emails are always sent. */
  readonly lifecycleOptOut: boolean;
}

/** `users` carries no row security; every statement is scoped by the account id it is given. */
@Injectable()
export class EmailPreferencesService {
  private readonly logger = new Logger(EmailPreferencesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly tokens: UnsubscribeTokens,
  ) {}

  async get(userId: string): Promise<EmailPreferences> {
    const rows: { optedOut: boolean }[] = await this.dataSource.query(
      `SELECT "lifecycle_email_opt_out_at" IS NOT NULL AS "optedOut"
         FROM "users" WHERE "id" = $1`,
      [userId],
    );
    return { lifecycleOptOut: rows[0]?.optedOut === true };
  }

  /** Keeps the first opt-out time when switched off again; clears it when switched back on. */
  async update(
    userId: string,
    { lifecycleOptOut }: EmailPreferences,
  ): Promise<EmailPreferences> {
    await this.dataSource.query(
      `UPDATE "users"
          SET "lifecycle_email_opt_out_at" =
              CASE WHEN $2::boolean THEN COALESCE("lifecycle_email_opt_out_at", now()) ELSE NULL END
        WHERE "id" = $1`,
      [userId, lifecycleOptOut],
    );
    return this.get(userId);
  }

  /**
   * Switches trial reminders off for the account a genuine token names. Says nothing back: the
   * caller answers the same for a valid, an invalid or a repeated token.
   */
  async unsubscribe(token: unknown): Promise<void> {
    const userId = this.tokens.verify(token);
    if (userId === null) {
      emitEmailLog(this.logger, "log", "email.unsubscribe", { valid: false });
      return;
    }
    await this.dataSource.query(
      `UPDATE "users" SET "lifecycle_email_opt_out_at" = now()
        WHERE "id" = $1 AND "lifecycle_email_opt_out_at" IS NULL`,
      [userId],
    );
    emitEmailLog(this.logger, "log", "email.unsubscribe", {
      valid: true,
      userId,
    });
  }
}
