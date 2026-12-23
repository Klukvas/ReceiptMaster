import {
  Controller,
  Get,
  Post,
  Body,
  HttpCode,
  UseGuards,
  Request,
} from "@nestjs/common";
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiBody,
  ApiResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { IsIn, IsOptional, IsString, Matches } from "class-validator";
import { JwtAuthGuard } from "../users/guards/jwt-auth.guard";
import { User } from "../users/entities/user.entity";
import { UserThrottlerGuard } from "../../common/guards/user-throttler.guard";
import { ApiFailureResponses } from "../../openapi/api-docs.decorators";
import { componentRef } from "../../openapi/zod-openapi";
import { SubscriptionService } from "./subscription.service";
import { CreemService } from "../creem/creem.service";
import { TrialService } from "./trial/trial.service";
import { TrialErrors } from "./trial/trial-errors";
import { clientIpOf, type ClientAddressSource } from "./trial/client-ip";

/** Promo codes as Creem issues them; anything else is refused before it reaches Creem. */
export const DISCOUNT_CODE_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** Per signed-in user, for the trial and the checkout: enough for retries, not for scripts. */
const BILLING_ACTION_THROTTLE = { default: { ttl: 60_000, limit: 5 } };

type AuthenticatedRequest = ClientAddressSource & { user: User };

export class CheckoutDto {
  @IsString()
  @IsIn(["pro", "business"])
  plan: "pro" | "business";

  @IsOptional()
  @IsString()
  @Matches(DISCOUNT_CODE_PATTERN)
  discountCode?: string;
}

export class ChangePlanDto {
  @IsString()
  @IsIn(["pro", "business"])
  plan: "pro" | "business";
}

@ApiTags("subscription")
@ApiBearerAuth("bearer")
@Controller("subscription")
@UseGuards(JwtAuthGuard)
export class SubscriptionController {
  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly creemService: CreemService,
    private readonly trials: TrialService,
  ) {}

  @Get("status")
  @ApiOperation({ summary: "Get current subscription status and usage" })
  @ApiResponse({
    status: 200,
    description:
      "plan is the effective plan (Start during the own trial); paidPlan is the stored plan",
    schema: componentRef("SubscriptionStatus"),
  })
  async getStatus(@Request() req: AuthenticatedRequest) {
    return this.subscriptionService.getStatus(req.user.id, clientIpOf(req));
  }

  @Post("trial")
  @HttpCode(200)
  @UseGuards(UserThrottlerGuard)
  @Throttle(BILLING_ACTION_THROTTLE)
  @ApiOperation({
    summary: "Start the 14-day Start trial on a free account",
    description:
      "Once per account, never after a paid subscription. No card and no charge: when it ends the account is back on Free.",
  })
  @ApiResponse({
    status: 200,
    description: "Trial started; the new status (trial.status = active)",
    schema: componentRef("SubscriptionStatus"),
  })
  @ApiFailureResponses({
    409: "TRIAL_NOT_ELIGIBLE: already trialled, on a paid plan, or has or had a paid subscription; TRIAL_UNAVAILABLE: trials are switched off or a limit is reached (status then reports trial.status = unavailable)",
    429: "More than 5 requests a minute for this account (RATE_LIMITED, with retryAfterSeconds)",
  })
  async startTrial(@Request() req: AuthenticatedRequest) {
    const clientIp = clientIpOf(req);
    const result = await this.trials.grant(req.user.id, clientIp);
    if (result.outcome === "ineligible") throw TrialErrors.TRIAL_NOT_ELIGIBLE();
    if (result.outcome === "refused") throw TrialErrors.TRIAL_UNAVAILABLE();
    return this.subscriptionService.getStatus(req.user.id, clientIp);
  }

  @Post("checkout")
  @UseGuards(UserThrottlerGuard)
  @Throttle(BILLING_ACTION_THROTTLE)
  @ApiOperation({ summary: "Create a hosted checkout and return its URL" })
  @ApiBody({ schema: componentRef("CheckoutRequest") })
  @ApiResponse({
    status: 201,
    description:
      "Checkout URL; discountApplied is false when no code was sent or Creem refused it (the checkout then runs at the full price)",
    schema: componentRef("CheckoutResponse"),
  })
  @ApiFailureResponses({
    400: "Unknown plan, discountCode not matching ^[A-Za-z0-9_.-]{1,64}$, or SUBSCRIPTION_ALREADY_EXISTS while a live subscription exists",
    429: "More than 5 requests a minute for this account (RATE_LIMITED, with retryAfterSeconds)",
    502: "PAYMENT_PROVIDER_FAILED",
    503: "BILLING_DISABLED or BILLING_UNAVAILABLE",
  })
  async checkout(
    @Request() req: AuthenticatedRequest,
    @Body() dto: CheckoutDto,
  ) {
    return this.creemService.createCheckout(
      req.user.id,
      req.user.email,
      dto.plan,
      dto.discountCode,
    );
  }

  @Post("portal")
  @ApiOperation({ summary: "Get the customer billing portal URL" })
  async portal(@Request() req: AuthenticatedRequest) {
    return this.creemService.createPortalSession(req.user.id);
  }

  @Post("change-plan")
  @HttpCode(200)
  @ApiOperation({
    summary: "Move the live subscription to another paid plan",
  })
  @ApiBody({ type: ChangePlanDto })
  async changePlan(
    @Request() req: AuthenticatedRequest,
    @Body() dto: ChangePlanDto,
  ) {
    await this.creemService.changePlan(req.user.id, dto.plan);
    return this.subscriptionService.getStatus(req.user.id, clientIpOf(req));
  }

  @Post("cancel")
  @HttpCode(200)
  @ApiOperation({
    summary: "Cancel the subscription at the end of the paid period",
  })
  async cancel(@Request() req: AuthenticatedRequest) {
    await this.creemService.cancelSubscription(req.user.id);
    return this.subscriptionService.getStatus(req.user.id, clientIpOf(req));
  }

  @Post("resume")
  @HttpCode(200)
  @ApiOperation({ summary: "Undo a cancellation that is still scheduled" })
  async resume(@Request() req: AuthenticatedRequest) {
    await this.creemService.resumeSubscription(req.user.id);
    return this.subscriptionService.getStatus(req.user.id, clientIpOf(req));
  }
}
