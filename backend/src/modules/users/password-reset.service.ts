import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import * as bcrypt from "bcrypt";
import { Repository } from "typeorm";
import { ApiErrors } from "../../common/errors/ApiError";
import { AuditLogService } from "../../common/services/audit-log.service";
import { resolveEmailLocale } from "../email/email-locale";
import { EMAIL_SENDER, type EmailSender } from "../email/email.types";
import { renderPasswordResetEmail } from "../email/templates/render-email";
import { bumpTokenVersion } from "./access-token";
import { User } from "./entities/user.entity";
import { frontendOrigin } from "./frontend-origin";
import {
  PasswordResetStore,
  PasswordResetStoreError,
  RESET_TOKEN_TTL_SECONDS,
  type PasswordResetRecord,
} from "./password-reset-store";
import { ResetRateLimitKeys } from "./password-reset-rate-limit";
import {
  RESET_TOKEN_PATTERN,
  accountFingerprint,
  fingerprintsMatch,
  hashResetToken,
  newResetToken,
  resetEmailIdempotencyKey,
} from "./password-reset-token";
import { emailEquals } from "./user-email";
import { UsersService } from "./users.service";

const BCRYPT_ROUNDS = 10;
const RESET_LINK_MINUTES = RESET_TOKEN_TTL_SECONDS / 60;
export const PASSWORD_RESET_AUDIT_ACTION = "PASSWORD_RESET";

export interface PasswordResetRequestInput {
  readonly email: string;
  readonly locale?: string;
  /**
   * The client IP as the throttler sees it (`req.ip` behind the trusted proxy), or null when
   * the request carries none; then only the per-address limits apply.
   */
  readonly clientIp: string | null;
}

export interface PasswordResetConfirmInput {
  readonly token: string;
  readonly password: string;
}

/** Who asked, for the audit row of a completed reset. */
export interface RequestOrigin {
  readonly ipAddress?: string;
  readonly userAgent?: string;
  readonly requestId?: string;
}

type ResetAccount = Pick<User, "id" | "email" | "password" | "isActive">;

const RESET_ACCOUNT_COLUMNS = {
  id: true,
  email: true,
  password: true,
  isActive: true,
} as const;

/** Error text from Redis is safe to log; any other error is named only (its text may hold input). */
const describeFailure = (error: unknown): string => {
  if (error instanceof PasswordResetStoreError) return error.message;
  return error instanceof Error ? error.name : typeof error;
};

/**
 * Password reset by emailed link. The request side never reveals whether an account exists
 * and never fails visibly; the confirm side fails closed. Logs carry user ids and error
 * names only: never the token, the link, the address or the password.
 */
@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);
  private readonly rateKeys: ResetRateLimitKeys;

  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly store: PasswordResetStore,
    private readonly usersService: UsersService,
    private readonly auditLog: AuditLogService,
    private readonly config: ConfigService,
    @Inject(EMAIL_SENDER) private readonly sender: EmailSender,
  ) {
    this.rateKeys = new ResetRateLimitKeys(config.get<string>("JWT_SECRET"));
  }

  /** Resolves in every case; the caller answers the same 202 whatever happened. */
  async requestReset(input: PasswordResetRequestInput): Promise<void> {
    try {
      await this.issueLink(input);
    } catch (error) {
      this.logger.warn(
        `password_reset.request.failed ${describeFailure(error)}`,
      );
    }
  }

  /**
   * Known and unknown addresses await the same work (counters, then the account lookup);
   * everything that only a real account needs happens after the response.
   */
  private async issueLink({
    email,
    locale,
    clientIp,
  }: PasswordResetRequestInput): Promise<void> {
    // Dormant: a stored link could never be delivered, so none is made.
    if (!this.sender.isEnabled()) return;
    const isWithinLimits = await this.isWithinLimits(email, clientIp);
    // Looked up even over a limit, so the response time does not reveal the counter state.
    const account = await this.users.findOne({
      where: { email: emailEquals(email) },
      select: RESET_ACCOUNT_COLUMNS,
    });
    if (!isWithinLimits || !account?.isActive) return;
    this.deliverLinkDetached(account, locale);
  }

  /** Every counter is incremented on every request, so a refused request still counts. */
  private async isWithinLimits(
    email: string,
    clientIp: string | null,
  ): Promise<boolean> {
    const checks = this.rateKeys.checksFor(email, clientIp);
    const counts = await this.store.countRequests(checks);
    const exceeded = checks.filter(({ limit }, index) => counts[index] > limit);
    if (exceeded.length === 0) return true;
    const names = exceeded.map(({ name }) => name).join(",");
    this.logger.warn(`password_reset.request.rate_limited limits=${names}`);
    return false;
  }

  /**
   * Not awaited: the response time must not depend on Redis, rendering or the provider, nor
   * its outcome on their failures. The catch is attached at once, so nothing goes unhandled.
   */
  private deliverLinkDetached(
    account: ResetAccount,
    locale: string | undefined,
  ): void {
    this.deliverLink(account, locale).catch((error: unknown) =>
      this.logger.warn(
        `password_reset.email.failed user=${account.id} ${describeFailure(error)}`,
      ),
    );
  }

  private async deliverLink(
    account: ResetAccount,
    requestedLocale: string | undefined,
  ): Promise<void> {
    const token = newResetToken();
    const tokenHash = hashResetToken(token);
    await this.store.save(tokenHash, {
      userId: account.id,
      fp: accountFingerprint(account.password, account.email),
    });
    const locale = resolveEmailLocale(requestedLocale);
    const rendered = renderPasswordResetEmail({
      locale,
      resetUrl: `${frontendOrigin(this.config)}/reset-password#token=${token}`,
      expiresInMinutes: RESET_LINK_MINUTES,
    });
    await this.sender.send({
      kind: "password_reset",
      locale,
      to: { email: account.email, userId: account.id },
      ...rendered,
      idempotencyKey: resetEmailIdempotencyKey(tokenHash),
    });
  }

  /**
   * Sets the new password and ends every session, in the lock order changePassword uses.
   * The link is consumed before the transaction; if that fails the link stays spent and
   * the user requests a new one. No session is issued: the user signs in afresh.
   */
  async confirmReset(
    { token, password }: PasswordResetConfirmInput,
    origin: RequestOrigin,
  ): Promise<void> {
    const record = await this.takeRecord(token);
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    await this.users.manager.transaction(async (manager) => {
      const account = await manager.findOne(User, {
        where: { id: record.userId },
        select: RESET_ACCOUNT_COLUMNS,
        lock: { mode: "for_no_key_update" },
      });
      if (!account?.isActive || !this.isCurrent(record, account)) {
        throw ApiErrors.PASSWORD_RESET_TOKEN_INVALID();
      }
      // Also how an account created through Google gets a password of its own. Its random
      // hash still fingerprints the link like any other (accountFingerprint never sees null).
      await manager.update(User, account.id, {
        password: passwordHash,
        password_set: true,
      });
      if ((await bumpTokenVersion(manager, account.id)) === null) {
        throw ApiErrors.PASSWORD_RESET_TOKEN_INVALID();
      }
      await this.usersService.revokeAllUserTokens(account.id, manager);
    });
    this.logger.log(`password_reset.completed user=${record.userId}`);
    await this.auditLog.log({
      userId: record.userId,
      action: PASSWORD_RESET_AUDIT_ACTION,
      entityType: "user",
      entityId: record.userId,
      ...origin,
    });
  }

  private async takeRecord(token: string): Promise<PasswordResetRecord> {
    if (typeof token !== "string" || !RESET_TOKEN_PATTERN.test(token)) {
      throw ApiErrors.PASSWORD_RESET_TOKEN_INVALID();
    }
    let record: PasswordResetRecord | null;
    try {
      record = await this.store.take(hashResetToken(token));
    } catch (error) {
      this.logger.error(
        `password_reset.confirm.store_unavailable ${describeFailure(error)}`,
      );
      throw ApiErrors.PASSWORD_RESET_UNAVAILABLE();
    }
    if (!record) throw ApiErrors.PASSWORD_RESET_TOKEN_INVALID();
    return record;
  }

  private isCurrent(record: PasswordResetRecord, account: ResetAccount) {
    return fingerprintsMatch(
      record.fp,
      accountFingerprint(account.password, account.email),
    );
  }
}
