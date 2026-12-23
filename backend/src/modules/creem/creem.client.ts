import { createHmac } from "crypto";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import { ApiErrors } from "../../common/errors/ApiError";
import { EnvConfig } from "../../config/env.schema";
import {
  type CreemSubscription,
  creemSubscriptionSchema,
} from "./creem.webhook";

const PRODUCTION_API_URL = "https://api.creem.io";
const TEST_API_URL = "https://test-api.creem.io";
const REQUEST_TIMEOUT_MS = 10_000;
const CHECKOUT_PATH = "/v1/checkouts";

const httpsUrlSchema = z
  .string()
  .url()
  .refine((value) => value.startsWith("https://"), "Must be an https URL");

const checkoutResponseSchema = z.object({ checkout_url: httpsUrlSchema });
const portalResponseSchema = z.object({ customer_portal_link: httpsUrlSchema });

/**
 * How Creem bills a product switch: charge the prorated difference now, or switch without
 * any charge or credit and bill the new price from the next period.
 */
export type PlanChangeBilling =
  | "proration-charge-immediately"
  | "proration-none";

export interface CreateCheckoutParams {
  productId: string;
  userId: string;
  customerEmail: string;
  successUrl: string;
  /** Already validated against the promo code pattern. */
  discountCode?: string;
}

export interface CheckoutLink {
  checkoutUrl: string;
  /** Whether Creem accepted the discount code; false when none was sent. */
  discountApplied: boolean;
}

/** A non-2xx answer from Creem; the body is kept only to classify the failure. */
class CreemHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Creem responded ${status}`);
    this.name = "CreemHttpError";
  }
}

const DISCOUNT_REJECTION_STATUSES: ReadonlySet<number> = new Set([400, 422]);

/** Only a refusal that names the discount is retried without it; anything else is real. */
function isDiscountRejection(error: unknown): error is CreemHttpError {
  return (
    error instanceof CreemHttpError &&
    DISCOUNT_REJECTION_STATUSES.has(error.status) &&
    /discount/i.test(error.body)
  );
}

/** Versioned, so the derived key can be rotated apart from the JWT secret it comes from. */
const PROMO_LOG_KEY_CONTEXT = "promo-log:v1";

/**
 * Promo codes reach the logs only as this HMAC, under a key derived from a server secret:
 * codes are short and guessable, so a plain hash could be reversed by trying candidates.
 */
export function discountCodeDigest(code: string, serverSecret: string): string {
  const key = createHmac("sha256", serverSecret)
    .update(PROMO_LOG_KEY_CONTEXT)
    .digest();
  return createHmac("sha256", key)
    .update(code, "utf8")
    .digest("hex")
    .slice(0, 16);
}

/** The retry is a new checkout for Creem, so it must not share the first attempt's id. */
const NO_DISCOUNT_REQUEST_SUFFIX = ":nodiscount";

/** Thin HTTP client for the Creem endpoints the app calls. */
@Injectable()
export class CreemClient {
  private readonly logger = new Logger(CreemClient.name);

  constructor(private readonly configService: ConfigService<EnvConfig>) {}

  isConfigured(): boolean {
    return Boolean(this.configService.get("CREEM_API_KEY"));
  }

  /**
   * With a discount code, a 400/422 that names the discount is retried once without it, so
   * a bad code never blocks payment; every other failure propagates as before.
   */
  async createCheckout(params: CreateCheckoutParams): Promise<CheckoutLink> {
    const body = {
      product_id: params.productId,
      request_id: params.userId,
      success_url: params.successUrl,
      customer: { email: params.customerEmail },
      metadata: { userId: params.userId },
    };
    const code = params.discountCode;
    if (!code) {
      const response = await this.post(
        CHECKOUT_PATH,
        checkoutResponseSchema,
        body,
      );
      return { checkoutUrl: response.checkout_url, discountApplied: false };
    }
    const discounted = await this.tryDiscountedCheckout(body, code);
    if (discounted) return { checkoutUrl: discounted, discountApplied: true };
    const retry = await this.post(CHECKOUT_PATH, checkoutResponseSchema, {
      ...body,
      request_id: `${params.userId}${NO_DISCOUNT_REQUEST_SUFFIX}`,
    });
    return { checkoutUrl: retry.checkout_url, discountApplied: false };
  }

  /** The checkout URL, or null when Creem refused the code itself. */
  private async tryDiscountedCheckout(
    body: Record<string, unknown>,
    code: string,
  ): Promise<string | null> {
    const digest = this.discountLogId(code);
    try {
      const response = await this.send(CHECKOUT_PATH, checkoutResponseSchema, {
        ...body,
        discount_code: code,
      });
      return response.checkout_url;
    } catch (error) {
      if (isDiscountRejection(error)) {
        this.logger.warn(
          `Creem refused discount code ${digest} (HTTP ${error.status}); checkout retried without it`,
        );
        return null;
      }
      // The response body may echo the code, so this failure is logged without it.
      this.logger.error(
        `Creem request POST ${CHECKOUT_PATH} with discount code ${digest} failed: ${
          error instanceof CreemHttpError
            ? `HTTP ${error.status}`
            : error instanceof Error
              ? error.name
              : typeof error
        }`,
      );
      throw ApiErrors.PAYMENT_PROVIDER_FAILED();
    }
  }

  /** How a code appears in the logs; without the secret (a bare test config) not at all. */
  private discountLogId(code: string): string {
    const secret: unknown = this.configService.get("JWT_SECRET");
    if (typeof secret !== "string" || secret.length === 0) return "[unkeyed]";
    return `hmac:${discountCodeDigest(code, secret)}`;
  }

  async createPortalLink(customerId: string): Promise<string> {
    const response = await this.post(
      "/v1/customers/billing",
      portalResponseSchema,
      { customer_id: customerId },
    );
    return response.customer_portal_link;
  }

  async changeSubscriptionProduct(
    subscriptionId: string,
    productId: string,
    billing: PlanChangeBilling,
  ): Promise<CreemSubscription> {
    return this.post(
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/upgrade`,
      creemSubscriptionSchema,
      { product_id: productId, update_behavior: billing },
    );
  }

  /** Scheduled: the subscription stays paid for and usable until the period ends. */
  async cancelSubscriptionAtPeriodEnd(
    subscriptionId: string,
  ): Promise<CreemSubscription> {
    return this.post(
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
      creemSubscriptionSchema,
      { mode: "scheduled" },
    );
  }

  async resumeSubscription(subscriptionId: string): Promise<CreemSubscription> {
    return this.post(
      `/v1/subscriptions/${encodeURIComponent(subscriptionId)}/resume`,
      creemSubscriptionSchema,
      {},
    );
  }

  private baseUrl(): string {
    return this.configService.get("CREEM_ENVIRONMENT") === "production"
      ? PRODUCTION_API_URL
      : TEST_API_URL;
  }

  /** Any failure, including an unexpected response shape, is logged here and answered as 502. */
  private async post<T>(
    path: string,
    responseSchema: z.ZodType<T>,
    body: unknown,
  ): Promise<T> {
    try {
      return await this.send(path, responseSchema, body);
    } catch (error) {
      this.logger.error(
        `Creem request POST ${path} failed`,
        error instanceof CreemHttpError
          ? `${error.message}: ${error.body}`
          : error instanceof Error
            ? error.stack
            : String(error),
      );
      throw ApiErrors.PAYMENT_PROVIDER_FAILED();
    }
  }

  /** The raw call: throws CreemHttpError on a non-2xx answer and logs nothing. */
  private async send<T>(
    path: string,
    responseSchema: z.ZodType<T>,
    body: unknown,
  ): Promise<T> {
    const apiKey = this.configService.get("CREEM_API_KEY");
    if (!apiKey) throw new Error("CREEM_API_KEY is not configured");

    const response = await fetch(`${this.baseUrl()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok)
      throw new CreemHttpError(response.status, await response.text());
    return responseSchema.parse(await response.json());
  }
}
