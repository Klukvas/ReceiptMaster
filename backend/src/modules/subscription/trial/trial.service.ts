import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, EntityManager } from "typeorm";
import {
  notifyOps,
  OpsAlertsService,
} from "../../../common/ops-alerts/ops-alerts.service";
import { UserSubscription } from "../entities/user-subscription.entity";
import {
  readTrialSettings,
  TRIAL_INTERVAL,
  TRIAL_IP_LIMIT,
  TrialSettings,
} from "./trial.config";
import { TrialIpCounter, type TrialIpCounterPort } from "./trial-ip-counter";
import { TrialIpKeys } from "./trial-ip-keys";
import {
  activeTrialOf,
  isTrialEligible,
  type TrialSource,
  type TrialStatus,
} from "./trial-state";

/**
 * Why a grant was refused while the account itself is eligible:
 * - `ip_unchecked`: Redis could not count the address and the caller asked to fail closed;
 * - `busy`: another grant held the grant lock past the lock timeout.
 */
export type TrialRefusal =
  | "disabled"
  | "daily_cap"
  | "ip_cap"
  | "ip_unchecked"
  | "busy";

export type TrialGrantResult =
  | { outcome: "granted"; endsAt: Date }
  | { outcome: "ineligible" }
  | { outcome: "refused"; reason: TrialRefusal };

/**
 * What a grant does when Redis cannot count the address: the API refuses (an outage must not
 * open the per-IP cap to scripted accounts), registration grants and relies on the daily cap.
 */
export type IpCheckFailure = "refuse" | "grant";

/** A slot reserved for this grant, or none (no address, or the check failed open). */
type IpReservation = { key: string | null } | { refusal: TrialRefusal };

const INELIGIBLE: TrialGrantResult = { outcome: "ineligible" };
const GRANT_LOCK_KEY = "start-trial-grant";
/** A stalled grant must never hold registrations: past this wait the grant is refused. */
const GRANT_LOCK_TIMEOUT = "2s";
/** PostgreSQL `lock_not_available`, raised when `lock_timeout` expires. */
const LOCK_NOT_AVAILABLE = "55P03";

/** Grants today: a trial granted at T ends at T + the trial interval. */
const GRANTS_TODAY_SQL = `SELECT count(*)::int AS "count" FROM "user_subscriptions"
  WHERE "trial_ends_at" >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') + $1::interval`;

/**
 * The atomic grant. A new account gets its row here; an existing row is only updated while
 * it was never trialled and never paid, so a concurrent payment or a second grant wins nothing.
 */
const GRANT_SQL = `INSERT INTO "user_subscriptions" ("user_id", "plan", "trial_ends_at")
  VALUES ($1, 'free', now() + $2::interval)
  ON CONFLICT ("user_id") DO UPDATE
    SET "trial_ends_at" = EXCLUDED."trial_ends_at", "updated_at" = now()
    WHERE "user_subscriptions"."trial_ends_at" IS NULL
      AND "user_subscriptions"."plan" = 'free'
      AND "user_subscriptions"."creem_subscription_id" IS NULL
      AND "user_subscriptions"."creem_event_at" IS NULL
  RETURNING "trial_ends_at"`;

/**
 * The own 14-day Start trial: one per account, never after a payment, behind a kill switch,
 * a global daily cap and a per-IP cap. Granting only writes `trial_ends_at`; the effective
 * plan reads it, so the trial ends by itself without a job.
 */
@Injectable()
export class TrialService {
  private readonly logger = new Logger(TrialService.name);
  private readonly settings: TrialSettings;
  private readonly ipKeys: TrialIpKeys;

  constructor(
    config: ConfigService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(TrialIpCounter) private readonly ipCounter: TrialIpCounterPort,
    @Optional() private readonly alerts?: OpsAlertsService,
  ) {
    this.settings = readTrialSettings(config);
    this.ipKeys = new TrialIpKeys(config.get<string>("JWT_SECRET"));
  }

  async grant(
    userId: string,
    clientIp: string | null,
    onIpCheckFailure: IpCheckFailure = "refuse",
  ): Promise<TrialGrantResult> {
    const subscription = await this.dataSource.manager.findOne(
      UserSubscription,
      { where: { user_id: userId } },
    );
    if (!isTrialEligible(subscription)) return INELIGIBLE;
    if (!this.settings.isEnabled) return refused("disabled");

    const reservation = await this.reserveIpSlot(clientIp, onIpCheckFailure);
    if ("refusal" in reservation) return refused(reservation.refusal);

    // Refused, ineligible or failed: the address keeps its slot only for a real grant.
    const result = await this.grantUnderLock(userId).catch(async (error) => {
      await this.releaseIpSlot(reservation.key);
      throw error;
    });
    if (result.outcome !== "granted") await this.releaseIpSlot(reservation.key);
    return result;
  }

  /** Registration never waits on a failure here: the account simply stays free. */
  async grantAtRegistration(
    userId: string,
    clientIp: string | null,
  ): Promise<void> {
    try {
      const result = await this.grant(userId, clientIp, "grant");
      if (result.outcome === "refused")
        this.logger.log(`trial.refused user=${userId} reason=${result.reason}`);
    } catch (error) {
      this.logger.warn(
        `trial.grant_failed user=${userId} ${error instanceof Error ? error.name : typeof error}`,
      );
    }
  }

  async statusFor(
    subscription: TrialSource | null,
    clientIp: string | null,
    now: Date = new Date(),
  ): Promise<TrialStatus> {
    const active = activeTrialOf(subscription, now);
    if (active) return active;
    if (!isTrialEligible(subscription)) return null;
    const isRefused =
      !this.settings.isEnabled ||
      (await this.isIpCapReached(clientIp)) ||
      (await this.isDailyCapReached(this.dataSource.manager));
    return isRefused ? { status: "unavailable" } : { status: "available" };
  }

  private async grantUnderLock(userId: string): Promise<TrialGrantResult> {
    try {
      return await this.dataSource.transaction((manager) =>
        this.grantInTransaction(manager, userId),
      );
    } catch (error) {
      if (!isLockTimeout(error)) throw error;
      this.logger.warn(`trial.grant_lock_timeout user=${userId}`);
      return refused("busy");
    }
  }

  private async grantInTransaction(
    manager: EntityManager,
    userId: string,
  ): Promise<TrialGrantResult> {
    await manager.query(`SET LOCAL lock_timeout = '${GRANT_LOCK_TIMEOUT}'`);
    // One grant at a time, so the daily count and the grant after it cannot interleave.
    await manager.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      GRANT_LOCK_KEY,
    ]);
    const grantedToday = await this.countGrantsToday(manager);
    if (grantedToday >= this.settings.dailyCap) return refused("daily_cap");

    const rows: { trial_ends_at: Date }[] = await manager.query(GRANT_SQL, [
      userId,
      TRIAL_INTERVAL,
    ]);
    if (rows.length === 0) return INELIGIBLE;

    if (grantedToday + 1 >= this.settings.dailyCap) {
      this.logger.warn(`trial.daily_cap_reached cap=${this.settings.dailyCap}`);
      notifyOps(this.alerts, { category: "trial_cap", id: utcDay() });
    }
    return { outcome: "granted", endsAt: new Date(rows[0].trial_ends_at) };
  }

  private async reserveIpSlot(
    clientIp: string | null,
    onFailure: IpCheckFailure,
  ): Promise<IpReservation> {
    if (clientIp === null) return { key: null };
    const key = this.ipKeys.forIp(clientIp);
    try {
      const isReserved = await this.ipCounter.reserve(
        key,
        TRIAL_IP_LIMIT.limit,
        TRIAL_IP_LIMIT.windowSeconds,
      );
      return isReserved ? { key } : { refusal: "ip_cap" };
    } catch (error) {
      this.logger.warn(
        `trial.ip_check_failed on_failure=${onFailure} ${errorName(error)}`,
      );
      return onFailure === "grant"
        ? { key: null }
        : { refusal: "ip_unchecked" };
    }
  }

  private async releaseIpSlot(key: string | null): Promise<void> {
    if (key === null) return;
    try {
      await this.ipCounter.release(key);
    } catch (error) {
      // The slot then lapses with its window; nothing else depends on it.
      this.logger.warn(`trial.ip_release_failed ${errorName(error)}`);
    }
  }

  /** For the status only; an unreadable counter reads as reached, as the API would refuse. */
  private async isIpCapReached(clientIp: string | null): Promise<boolean> {
    if (clientIp === null) return false;
    try {
      const count = await this.ipCounter.read(this.ipKeys.forIp(clientIp));
      return count >= TRIAL_IP_LIMIT.limit;
    } catch (error) {
      this.logger.warn(
        `trial.ip_check_failed on_failure=status ${errorName(error)}`,
      );
      return true;
    }
  }

  private async isDailyCapReached(manager: EntityManager): Promise<boolean> {
    return (await this.countGrantsToday(manager)) >= this.settings.dailyCap;
  }

  private async countGrantsToday(manager: EntityManager): Promise<number> {
    const rows: { count: number }[] = await manager.query(GRANTS_TODAY_SQL, [
      TRIAL_INTERVAL,
    ]);
    return Number(rows[0]?.count ?? 0);
  }
}

function refused(reason: TrialRefusal): TrialGrantResult {
  return { outcome: "refused", reason };
}

function isLockTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, driverError } = error as {
    code?: unknown;
    driverError?: { code?: unknown };
  };
  return (
    code === LOCK_NOT_AVAILABLE || driverError?.code === LOCK_NOT_AVAILABLE
  );
}

function utcDay(): string {
  return new Date().toISOString().slice(0, 10);
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
