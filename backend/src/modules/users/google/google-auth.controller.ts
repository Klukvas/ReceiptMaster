import {
  Body,
  Controller,
  Get,
  HttpCode,
  Logger,
  Optional,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { ApiErrors } from "../../../common/errors/ApiError";
import { ApiFailureResponses } from "../../../openapi/api-docs.decorators";
import { TrialService } from "../../subscription/trial/trial.service";
import { clientIpOf } from "../../subscription/trial/client-ip";
import { AuthResponseDto } from "../dto/auth-response.dto";
import { User } from "../entities/user.entity";
import { JsonContentTypeGuard } from "../guards/json-content-type.guard";
import { JwtAuthGuard } from "../guards/jwt-auth.guard";
import { UsersService } from "../users.service";
import { WelcomeEmailService } from "../welcome-email.service";
import {
  GoogleExchangeDto,
  GoogleLinkDto,
  GoogleLinkResponseDto,
} from "./google-auth.dto";
import {
  bindingCookieOf,
  clearBindingCookie,
  setBindingCookie,
} from "./google-binding-cookie";
import type { GoogleOAuthConfig } from "./google-config";
import {
  GoogleSignInEnabledGuard,
  requireGoogleOAuth,
} from "./google-sign-in-enabled.guard";
import {
  GoogleSignInService,
  sanitizeLocale,
  type CallbackOutcome,
} from "./google-sign-in.service";

const DONE_PATH = "/auth/google/done";

/** The fixed done page; the result rides in the fragment, which never reaches a server. */
const doneUrl = (oauth: GoogleOAuthConfig, outcome: CallbackOutcome): string =>
  outcome.kind === "code"
    ? `${oauth.publicOrigin}${DONE_PATH}#code=${outcome.code}`
    : `${oauth.publicOrigin}${DONE_PATH}#error=${outcome.error}`;

/** A redirect that carries a code or a state is never cached nor sent on as a Referer. */
function redirect(response: Response, url: string): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.redirect(302, url);
}

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error;

/**
 * Sign in with Google (authorization code flow with PKCE). Every route answers like an
 * unknown one (404) until GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are both set;
 * that guard runs first, before the per-IP throttler.
 */
@ApiTags("auth")
@Controller("auth/google")
@UseGuards(GoogleSignInEnabledGuard, ThrottlerGuard)
export class GoogleAuthController {
  private readonly logger = new Logger(GoogleAuthController.name);

  constructor(
    private readonly googleSignIn: GoogleSignInService,
    private readonly usersService: UsersService,
    private readonly welcomeEmails: WelcomeEmailService,
    private readonly config: ConfigService,
    @Optional() private readonly trials?: TrialService,
  ) {}

  @Get("start")
  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @ApiOperation({
    summary: "Start signing in with Google",
    description:
      "Sets the HttpOnly binding cookie and redirects (302) to Google's consent screen. If the sign-in store is down, redirects to /auth/google/done#error=google_failed instead. 404 while Google sign-in is not configured.",
  })
  @ApiFailureResponses({
    404: "Google sign-in is not configured (the same answer as an unknown route)",
    429: "More than 20 starts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async start(
    @Query("locale") locale: unknown,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const oauth = requireGoogleOAuth(this.config, request);
    try {
      const flow = await this.googleSignIn.start(oauth, {
        intent: "login",
        locale: sanitizeLocale(locale),
      });
      setBindingCookie(response, oauth, flow.binding);
      redirect(response, flow.url);
    } catch (error) {
      this.logger.warn(`google_sign_in.start.failed ${errorName(error)}`);
      redirect(
        response,
        doneUrl(oauth, { kind: "error", error: "google_failed" }),
      );
    }
  }

  @Post("link")
  @HttpCode(200)
  @UseGuards(JsonContentTypeGuard, JwtAuthGuard)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiBearerAuth("bearer")
  @ApiOperation({
    summary: "Start connecting Google to the signed-in account",
    description:
      "Checks the current password, sets the HttpOnly binding cookie and returns the Google consent URL to navigate to. The Google account's verified email must equal the account's email.",
  })
  @ApiFailureResponses({
    400: 'VALIDATION_ERROR "Current password is incorrect", or PASSWORD_NOT_SET for an account without a password',
    401: "Unauthorized",
    404: "Google sign-in is not configured (the same answer as an unknown route)",
    415: "Content-Type is not application/json (UNSUPPORTED_MEDIA_TYPE)",
    429: "More than 5 attempts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
    503: "The sign-in store is unreachable (GOOGLE_SIGN_IN_UNAVAILABLE)",
  })
  async link(
    @Body() body: GoogleLinkDto,
    @Req() request: Request & { user: User },
    @Res({ passthrough: true }) response: Response,
  ): Promise<GoogleLinkResponseDto> {
    const oauth = requireGoogleOAuth(this.config, request);
    const userId = request.user.id;
    await this.usersService.verifyCurrentPassword(userId, body.currentPassword);
    let flow: { url: string; binding: string };
    try {
      flow = await this.googleSignIn.start(oauth, { intent: "link", userId });
    } catch (error) {
      this.logger.error(
        `google_sign_in.link.store_unavailable ${errorName(error)}`,
      );
      throw ApiErrors.GOOGLE_SIGN_IN_UNAVAILABLE();
    }
    setBindingCookie(response, oauth, flow.binding);
    return { url: flow.url };
  }

  @Get("callback")
  @Throttle({ default: { ttl: 60000, limit: 20 } })
  @ApiOperation({
    summary: "Google's redirect back",
    description:
      "Requires the binding cookie of the browser that started the flow. Redirects (302) to /auth/google/done#code=<one-time code> or #error=access_denied|invalid_state|google_failed.",
  })
  @ApiFailureResponses({
    404: "Google sign-in is not configured (the same answer as an unknown route)",
    429: "More than 20 callbacks a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async callback(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const oauth = requireGoogleOAuth(this.config, request);
    const outcome = await this.googleSignIn.callback(
      oauth,
      {
        state: request.query.state,
        code: request.query.code,
        error: request.query.error,
      },
      bindingCookieOf(request),
    );
    if (outcome.kind === "code")
      setBindingCookie(response, oauth, outcome.binding);
    else clearBindingCookie(response, oauth);
    redirect(response, doneUrl(oauth, outcome));
  }

  @Post("exchange")
  @HttpCode(200)
  @UseGuards(JsonContentTypeGuard)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @ApiOperation({
    summary: "Redeem the one-time code for a session",
    description:
      "Requires the binding cookie set by the callback; the code works once, for 60 seconds, and is spent by any attempt. Signs in the account linked to the Google account, or creates one (a new account gets the welcome email and the trial, like a sign-up), or finishes connecting Google from Profile.",
  })
  @ApiFailureResponses({
    400: "GOOGLE_SIGN_IN_FAILED (unknown, used, expired or foreign code, inactive account), GOOGLE_EMAIL_UNVERIFIED, GOOGLE_EMAIL_MISMATCH, or a malformed body",
    404: "Google sign-in is not configured (the same answer as an unknown route)",
    409: "GOOGLE_ACCOUNT_EXISTS: an account with this email exists and is not linked (sign in with the password, then connect Google in Profile); the body carries `email`, the verified Google address. GOOGLE_LINK_CONFLICT",
    415: "Content-Type is not application/json (UNSUPPORTED_MEDIA_TYPE)",
    429: "More than 10 attempts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
    503: "The sign-in store is unreachable (GOOGLE_SIGN_IN_UNAVAILABLE)",
  })
  async exchange(
    @Body() body: GoogleExchangeDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResponseDto> {
    const oauth = requireGoogleOAuth(this.config, request);
    // Spent by this attempt whatever its outcome, like the code itself.
    clearBindingCookie(response, oauth);
    const result = await this.googleSignIn.redeem(
      { code: body.code, attribution: body.attribution, locale: body.locale },
      bindingCookieOf(request),
    );
    if (result.created) {
      // As after a sign-up: mail never awaited, the trial awaited but never throwing.
      this.welcomeEmails.sendDetached(
        result.session.user,
        result.locale ?? undefined,
      );
      await this.trials?.grantAtRegistration(
        result.session.user.id,
        clientIpOf(request),
      );
    }
    return result.session;
  }
}
