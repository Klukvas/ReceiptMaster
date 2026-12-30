import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { Cron } from "@nestjs/schedule";
import { isUUID } from "class-validator";
import { ZodError } from "zod";
import { ApiErrors } from "../../common/errors/ApiError";
import {
  notifyOps,
  OpsAlertsService,
} from "../../common/ops-alerts/ops-alerts.service";
import { EnvConfig } from "../../config/env.schema";
import {
  UserSubscription,
  PlanName,
  BillingStatus,
  isBillingStatus,
  isLiveBillingStatus,
} from "../subscription/entities/user-subscription.entity";
import { handleAdjustment } from "./creem-adjustments";
import {
  type GrantContext,
  linkEndingStatus,
  STATUS_BY_EVENT,
  toDate,
  withPaymentGuard,
} from "./creem-payments";
import {
  type CheckoutLink,
  CreemClient,
  type PlanChangeBilling,
} from "./creem.client";
import {
  type CreemEvent,
  type CreemSubscription,
  isValidCreemSignature,
  parseCreemCheckout,
  parseCreemEvent,
  parseCreemSubscription,
  referenceId,
} from "./creem.webhook";

const DEFAULT_FRONTEND_URL = "http://localhost:5173";
const CHECKOUT_RETURN_PATH = "/settings?tab=subscription";

const ACTIVATION_EVENTS: ReadonlySet<string> = new Set([
  "subscription.active",
  "subscription.paid",
  "subscription.trialing",
]);

/** Nothing is billed in these statuses, so the plan ends with the paid period. */
const UNPAID_STATUSES: readonly BillingStatus[] = ["canceled", "paused"];

type PaidPlan = Exclude<PlanName, "free">;

const PLAN_RANK: Readonly<Record<PlanName, number>> = {
  free: 0,
  pro: 1,
  business: 2,
};

/** Statuses in which the plan can be switched or the subscription cancelled. */
const CHANGEABLE_STATUSES: readonly BillingStatus[] = ["active", "trialing"];
const CANCELLABLE_STATUSES: readonly BillingStatus[] = [
  ...CHANGEABLE_STATUSES,
  "past_due",
];

/** Keeps a trial end already set (a payment during the trial), else marks it used now. */
const CONSUME_TRIAL = () => `COALESCE("trial_ends_at", now())`;

/** A subscription row that is linked to a Creem subscription. */
type LinkedSubscription = UserSubscription & { creem_subscription_id: string };

@Injectable()
export class CreemService {
  private readonly logger = new Logger(CreemService.name);
  private readonly proProductId: string | undefined;
  private readonly businessProductId: string | undefined;

  constructor(
    private readonly configService: ConfigService<EnvConfig>,
    @InjectRepository(UserSubscription)
    private readonly subscriptionRepo: Repository<UserSubscription>,
    private readonly creemClient: CreemClient,
    @Optional() private readonly alerts?: OpsAlertsService,
  ) {
    this.proProductId = this.configService.get("CREEM_PRO_PRODUCT_ID");
    this.businessProductId = this.configService.get(
      "CREEM_BUSINESS_PRODUCT_ID",
    );
    this.logger.log(
      this.isBillingEnabled()
        ? `Billing enabled (Creem ${this.configService.get("CREEM_ENVIRONMENT") ?? "test"})`
        : "Billing is disabled",
    );
  }

  isBillingEnabled(): boolean {
    return this.configService.get("BILLING_ENABLED", false) === true;
  }

  assertBillingEnabled(): void {
    if (!this.isBillingEnabled()) throw ApiErrors.BILLING_DISABLED();
  }

  /** The missing setting is named in the log; the caller only learns payments are unavailable. */
  private misconfigured(detail: string): Error {
    this.logger.error(`Billing is enabled but misconfigured: ${detail}`);
    return ApiErrors.BILLING_UNAVAILABLE();
  }

  private assertCreemConfigured(): void {
    this.assertBillingEnabled();
    if (!this.creemClient.isConfigured()) {
      throw this.misconfigured("CREEM_API_KEY is not set");
    }
  }

  private getProductId(plan: PaidPlan): string {
    const productId =
      plan === "pro" ? this.proProductId : this.businessProductId;
    if (!productId) {
      throw this.misconfigured(`no Creem product ID for plan ${plan}`);
    }
    return productId;
  }

  /** Returns the plan for a known product ID, or null for unknown IDs. */
  private resolvePlanFromProductId(productId: string | null): PaidPlan | null {
    if (productId && productId === this.proProductId) return "pro";
    if (productId && productId === this.businessProductId) return "business";
    this.logger.error(
      `Unknown productId "${productId}" — check CREEM_PRO_PRODUCT_ID / CREEM_BUSINESS_PRODUCT_ID env vars`,
    );
    return null;
  }

  /**
   * Works from the stored plan: during the own trial the account is still free here, so it
   * buys like any free account. A refused discount code never blocks the checkout.
   */
  async createCheckout(
    userId: string,
    userEmail: string,
    plan: PaidPlan,
    discountCode?: string,
  ): Promise<CheckoutLink> {
    this.assertCreemConfigured();

    const existing = await this.subscriptionRepo.findOne({
      where: { user_id: userId },
    });
    // A second checkout next to a live subscription would bill the user twice.
    if (
      existing?.creem_subscription_id &&
      existing.creem_status !== "canceled"
    ) {
      throw ApiErrors.SUBSCRIPTION_ALREADY_EXISTS();
    }

    const frontendUrl =
      this.configService.get("FRONTEND_URL") ?? DEFAULT_FRONTEND_URL;
    return this.creemClient.createCheckout({
      productId: this.getProductId(plan),
      userId,
      customerEmail: userEmail,
      successUrl: `${frontendUrl}${CHECKOUT_RETURN_PATH}`,
      discountCode,
    });
  }

  async createPortalSession(userId: string): Promise<{ url: string }> {
    this.assertCreemConfigured();

    const subscription = await this.subscriptionRepo.findOne({
      where: { user_id: userId },
    });
    if (
      !subscription?.creem_customer_id ||
      !subscription.creem_subscription_id
    ) {
      throw ApiErrors.SUBSCRIPTION_NOT_FOUND();
    }

    const url = await this.creemClient.createPortalLink(
      subscription.creem_customer_id,
    );
    return { url };
  }

  /**
   * Moves a live subscription to another paid plan. An upgrade charges the prorated
   * difference at once; a downgrade switches without a charge or a credit and the lower
   * price applies from the next period.
   */
  async changePlan(userId: string, plan: PaidPlan): Promise<void> {
    this.assertCreemConfigured();
    const subscription = await this.requireLinked(userId, CHANGEABLE_STATUSES);
    if (subscription.plan === plan)
      throw ApiErrors.SUBSCRIPTION_PLAN_UNCHANGED();

    const billing: PlanChangeBilling =
      PLAN_RANK[plan] > PLAN_RANK[subscription.plan]
        ? "proration-charge-immediately"
        : "proration-none";
    const updated = await this.creemClient.changeSubscriptionProduct(
      subscription.creem_subscription_id,
      this.getProductId(plan),
      billing,
    );
    await this.applyProviderAnswer("api.change-plan", subscription, updated);
  }

  /** The plan stays until the paid period ends; the hourly downgrade moves it to free then. */
  async cancelSubscription(userId: string): Promise<void> {
    this.assertCreemConfigured();
    const subscription = await this.requireLinked(
      userId,
      CANCELLABLE_STATUSES,
      true,
    );
    const updated = await this.creemClient.cancelSubscriptionAtPeriodEnd(
      subscription.creem_subscription_id,
    );
    await this.applyProviderAnswer("api.cancel", subscription, updated);
  }

  /** Undoes a cancellation that has not taken effect yet. */
  async resumeSubscription(userId: string): Promise<void> {
    this.assertCreemConfigured();
    const subscription = await this.requireLinked(userId, ["scheduled_cancel"]);
    const updated = await this.creemClient.resumeSubscription(
      subscription.creem_subscription_id,
    );
    await this.applyProviderAnswer("api.resume", subscription, updated);
  }

  private async requireLinked(
    userId: string,
    allowedStatuses: readonly BillingStatus[],
    allowReversed = false,
  ): Promise<LinkedSubscription> {
    const subscription = await this.subscriptionRepo.findOne({
      where: { user_id: userId },
    });
    if (!subscription || !isLinked(subscription)) {
      throw ApiErrors.SUBSCRIPTION_NOT_FOUND();
    }
    // A retained billing link can be canceled, but cannot be upgraded or resumed.
    if (
      (subscription.plan === "free" && !allowReversed) ||
      !subscription.creem_status ||
      !allowedStatuses.includes(subscription.creem_status)
    ) {
      throw ApiErrors.SUBSCRIPTION_STATE_CONFLICT();
    }
    return subscription;
  }

  /**
   * Stores what Creem answered so the user sees the result without waiting for the
   * webhook. `creem_event_at` is left alone: the webhook that follows is newer and wins.
   */
  private async applyProviderAnswer(
    action: string,
    subscription: UserSubscription,
    data: CreemSubscription,
  ): Promise<void> {
    await this.syncSubscription(
      { eventType: action, eventAt: null, alerts: this.alerts },
      data,
      undefined,
      subscription.id,
    );
  }

  /** Keeps the stored plan and status when the payload carries unknown values. */
  private stateFrom(
    subscription: UserSubscription,
    data: CreemSubscription,
  ): Pick<UserSubscription, "creem_status" | "plan"> {
    return {
      plan:
        this.resolvePlanFromProductId(referenceId(data.product)) ??
        subscription.plan,
      creem_status: isBillingStatus(data.status)
        ? data.status
        : subscription.creem_status,
    };
  }

  /**
   * A wrong signature or a body that is not a Creem event is the sender's fault (400).
   * A missing secret is ours: it surfaces as 503 so Creem retries once it is fixed.
   */
  verifyWebhook(rawBody: string, signature: string): CreemEvent {
    this.assertBillingEnabled();

    const webhookSecret = this.configService.get("CREEM_WEBHOOK_SECRET");
    if (!webhookSecret) {
      throw this.misconfigured("CREEM_WEBHOOK_SECRET is not set");
    }
    if (!isValidCreemSignature(rawBody, signature, webhookSecret)) {
      throw ApiErrors.WEBHOOK_SIGNATURE_INVALID();
    }
    try {
      return parseCreemEvent(rawBody);
    } catch (error) {
      this.logger.warn(`Signed webhook body is not a Creem event: ${error}`);
      notifyOps(this.alerts, { category: "webhook_malformed", id: "envelope" });
      throw ApiErrors.WEBHOOK_PAYLOAD_INVALID();
    }
  }

  async handleWebhookEvent(event: CreemEvent): Promise<void> {
    this.assertBillingEnabled();
    this.logger.log(`Processing webhook event: ${event.eventType} ${event.id}`);

    const context: GrantContext = {
      alerts: this.alerts,
      eventType: event.eventType,
      eventAt: event.created_at ? new Date(event.created_at) : null,
    };
    try {
      await this.dispatch(event, context);
    } catch (error) {
      notifyOps(this.alerts, {
        category:
          error instanceof ZodError ? "webhook_malformed" : "webhook_failed",
        id: context.localSubscriptionId ?? "webhook",
      });
      if (!(error instanceof ZodError)) throw error;
      // A retry would carry the same malformed payload, so the event is acknowledged.
      this.logger.error(
        `Dropped ${event.eventType} ${event.id}: unexpected payload shape: ${error.message}`,
      );
    }
  }

  private async dispatch(
    event: CreemEvent,
    context: GrantContext,
  ): Promise<void> {
    const status = STATUS_BY_EVENT[event.eventType];

    if (
      event.eventType === "refund.created" ||
      event.eventType === "dispute.created"
    ) {
      await handleAdjustment(this.subscriptionRepo.manager, event, this.alerts);
    } else if (event.eventType === "checkout.completed") {
      await this.handleCheckoutCompleted(context, event.object);
    } else if (ACTIVATION_EVENTS.has(event.eventType)) {
      await this.activateSubscription(
        context,
        parseCreemSubscription(event.object),
        [],
      );
    } else if (event.eventType === "subscription.update") {
      await this.syncSubscription(
        context,
        parseCreemSubscription(event.object),
      );
    } else if (status) {
      await this.syncStatus(
        context,
        parseCreemSubscription(event.object),
        status,
      );
    } else {
      this.logger.log(`Unhandled event type: ${event.eventType}`);
    }
  }

  /** One-time purchases carry no subscription and grant nothing here. */
  private async handleCheckoutCompleted(
    context: GrantContext,
    payload: unknown,
  ): Promise<void> {
    const checkout = parseCreemCheckout(payload);
    if (!checkout.subscription) return;

    await this.activateSubscription(
      context,
      {
        ...checkout.subscription,
        ...(checkout.order?.transaction && {
          last_transaction: {
            id: checkout.order.transaction,
            status: "paid",
            created_at: toDate(checkout.order.created_at)?.getTime(),
          },
        }),
        product: checkout.subscription.product ?? checkout.product,
        customer:
          checkout.subscription.customer ??
          checkout.customer ??
          checkout.order?.customer,
      },
      [checkout.metadata],
    );
  }

  /**
   * Links the paid subscription to the user named in the checkout metadata. Renewals may
   * arrive without metadata, so an already linked subscription is matched by its id.
   */
  private async activateSubscription(
    context: GrantContext,
    data: CreemSubscription,
    fallbackMetadata: readonly (Record<string, unknown> | null | undefined)[],
  ): Promise<void> {
    const plan = this.resolvePlanFromProductId(referenceId(data.product));
    // A product this app does not sell must not grant a plan.
    if (!plan) {
      notifyOps(this.alerts, {
        category: "payment_unapplied",
        id: "webhook",
      });
      return;
    }

    const userId = findUserId([data.metadata, ...fallbackMetadata]);
    await withPaymentGuard(
      this.subscriptionRepo,
      context,
      data,
      userId ? { user_id: userId } : { creem_subscription_id: data.id },
      async (repo, subscription, pointer) => {
        const changes = this.activationChanges(
          subscription,
          context,
          data,
          plan,
        );
        await repo.update({ id: subscription.id }, { ...changes, ...pointer });
        this.logger.log(
          `${context.eventType}: subscription ${data.id} ${changes.creem_status}, plan=${changes.plan}`,
        );
      },
      () => {
        this.logger.error(
          `${context.eventType}: no local subscription row for payment`,
        );
        notifyOps(this.alerts, {
          category: "payment_unapplied",
          id: "webhook",
          plan,
        });
      },
    );
  }

  private activationChanges(
    subscription: UserSubscription,
    context: GrantContext,
    data: CreemSubscription,
    plan: PaidPlan,
  ) {
    const isSameSubscription = subscription.creem_subscription_id === data.id;
    if (
      !isSameSubscription &&
      subscription.creem_subscription_id &&
      isLiveBillingStatus(subscription.creem_status)
    ) {
      this.logger.error(
        `${context.eventType}: user ${subscription.user_id} now has two live Creem subscriptions: ${subscription.creem_subscription_id} and ${data.id}. Cancel one in Creem.`,
      );
    }

    const status: BillingStatus =
      data.status === "trialing" ? "trialing" : "active";
    return {
      // An activation can precede the new subscription's first paid event.
      ...(!isSameSubscription &&
        subscription.creem_transaction_id && {
          creem_transaction_id: null,
        }),
      creem_customer_id:
        referenceId(data.customer) ??
        (isSameSubscription ? subscription.creem_customer_id : null),
      creem_subscription_id: data.id,
      creem_status: status,
      plan,
      ...(context.late && lateKept(subscription)),
      // The hourly downgrade ends it with the period unless a fresh event says "active".
      ...(context.lateUnlinked && { creem_status: "canceled" as const }),
      // A renewal without a date must not erase the one a later cancel relies on.
      current_period_end:
        toDate(data.current_period_end_date) ??
        (isSameSubscription ? subscription.current_period_end : null),
      creem_event_at: context.eventAt ?? subscription.creem_event_at,
      // Sticky: a paid account has used up its trial, even after the downgrade to free.
      trial_ends_at: CONSUME_TRIAL,
    };
  }

  /**
   * A pause or cancellation delivered before the payment that links the row is kept on the
   * user's free row, so the payments delivered after it stay ending.
   */
  private async syncStatus(
    context: GrantContext,
    data: CreemSubscription,
    status: BillingStatus,
  ): Promise<void> {
    const found = await this.syncSubscription(context, data, status);
    const userId = findUserId([data.metadata]);
    if (!found && userId && UNPAID_STATUSES.includes(status))
      await linkEndingStatus(
        this.subscriptionRepo,
        context,
        data,
        status,
        userId,
      );
  }

  /** Resolves false when no row is linked to the subscription. */
  private async syncSubscription(
    context: GrantContext,
    data: CreemSubscription,
    status?: BillingStatus,
    localId?: string,
  ): Promise<boolean> {
    let found = true;
    await withPaymentGuard(
      this.subscriptionRepo,
      context,
      data,
      { creem_subscription_id: data.id, ...(localId && { id: localId }) },
      async (repo, row, pointer) => {
        const changes = status
          ? { creem_status: status }
          : this.stateFrom(row, data);
        await repo.update(
          { id: row.id },
          {
            ...changes,
            ...(context.late && lateKept(row)),
            ...pointer,
            current_period_end:
              toDate(data.current_period_end_date) ?? row.current_period_end,
            creem_event_at: context.eventAt ?? row.creem_event_at,
          },
        );
      },
      () => {
        found = false;
        this.logger.warn(
          `${context.eventType}: no subscription found for ${data.id}`,
        );
      },
    );
    return found;
  }

  /**
   * Cron: every hour, move subscriptions that are no longer billed to free once the paid
   * period is over (one bulk UPDATE). Without a known period end there is nothing left to
   * honour. `creem_event_at` is kept so a late replay cannot restore the plan. A paused
   * row that is already free (a reversed payment) keeps its link: the subscription can
   * still resume in Creem, so a second checkout must stay blocked.
   */
  @Cron("0 * * * *")
  async downgradeCanceledSubscriptions(): Promise<void> {
    if (!this.isBillingEnabled()) return;
    const result = await this.subscriptionRepo
      .createQueryBuilder()
      .update(UserSubscription)
      .set({
        plan: "free",
        creem_status: null,
        creem_subscription_id: null,
        creem_customer_id: null,
        current_period_end: null,
      })
      .where("creem_status IN (:...statuses)", { statuses: UNPAID_STATUSES })
      .andWhere("(creem_status = 'canceled' OR plan <> 'free')")
      .andWhere("(current_period_end IS NULL OR current_period_end < :now)", {
        now: new Date(),
      })
      .execute();

    if (result.affected && result.affected > 0) {
      this.logger.log(
        `Downgraded ${result.affected} expired subscription(s) to free`,
      );
    }
  }
}

/** The first metadata that names a user by UUID; the value comes from outside, so it is checked. */
function findUserId(
  metadataList: readonly (Record<string, unknown> | null | undefined)[],
): string | null {
  for (const metadata of metadataList) {
    const userId = metadata?.userId;
    if (typeof userId === "string" && isUUID(userId)) return userId;
  }
  return null;
}

/**
 * A late payment of the same subscription moves only the payment fields: a canceled or
 * paused row stays ending, and a paid plan is not swapped. A free row still gets the plan.
 */
function lateKept(
  row: UserSubscription,
): Partial<Pick<UserSubscription, "creem_status" | "plan">> {
  return {
    ...(row.creem_status && { creem_status: row.creem_status }),
    ...(row.plan !== "free" && { plan: row.plan }),
  };
}

function isLinked(
  subscription: UserSubscription,
): subscription is LinkedSubscription {
  return Boolean(subscription.creem_subscription_id);
}
