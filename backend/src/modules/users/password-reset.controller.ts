import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { Request } from "express";
import {
  ApiDataResponse,
  ApiFailureResponses,
} from "../../openapi/api-docs.decorators";
import {
  PasswordResetConfirmDto,
  PasswordResetRequestDto,
} from "./dto/password-reset.dto";
import { JsonContentTypeGuard } from "./guards/json-content-type.guard";
import { PasswordResetService, RequestOrigin } from "./password-reset.service";

export const PASSWORD_RESET_REQUESTED_MESSAGE =
  "If an account with this email exists, we have sent it a link to reset the password.";
export const PASSWORD_RESET_DONE_MESSAGE =
  "Your password has been changed. Sign in with the new password.";
const MAX_USER_AGENT_LENGTH = 500;

const originOf = (request: Request): RequestOrigin => ({
  ipAddress: request.ip,
  userAgent: request.headers["user-agent"]?.substring(0, MAX_USER_AGENT_LENGTH),
  requestId: (request as Request & { requestId?: string }).requestId,
});

/**
 * The same value the stock ThrottlerGuard tracks (req.ip behind the trusted proxy), else the
 * socket peer. Null rather than a placeholder, which would put every such request on one counter.
 */
const clientIpOf = (request: Request): string | null =>
  request.ip || request.socket?.remoteAddress || null;

// Throttle first, so refused bodies still count against the client's budget.
@ApiTags("auth")
@Controller("auth/password-reset")
@UseGuards(ThrottlerGuard, JsonContentTypeGuard)
export class PasswordResetController {
  constructor(private readonly passwordReset: PasswordResetService) {}

  @Post("request")
  @HttpCode(202)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({
    summary: "Email a password reset link",
    description:
      "Always the same 202 body, whether or not the address has an active account, the email service is configured, or a limit is reached: 3 requests per address per hour, 5 per address per 24 hours, 20 per client IP per 24 hours, an IPv6 client counted by its /64 prefix (above any of them nothing is sent). The link is valid for 30 minutes and works once; several links can be valid at the same time.",
  })
  @ApiDataResponse(
    202,
    "MessageResponse",
    "Accepted. A link was emailed if the address has an active account",
  )
  @ApiFailureResponses({
    400: "Malformed body: email missing, invalid or longer than 254 characters, or locale not one of uk, ru, en",
    415: "Content-Type is not application/json (UNSUPPORTED_MEDIA_TYPE)",
    429: "More than 5 requests a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async request(
    @Body() body: PasswordResetRequestDto,
    @Req() request: Request,
  ): Promise<{ message: string }> {
    await this.passwordReset.requestReset({
      email: body.email,
      locale: body.locale,
      clientIp: clientIpOf(request),
    });
    return { message: PASSWORD_RESET_REQUESTED_MESSAGE };
  }

  @Post("confirm")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @ApiOperation({
    summary: "Set a new password with a reset link token",
    description:
      "Consumes the link, sets the password and signs out every session (access tokens through the token version, refresh tokens by revocation). Issues no tokens: the user signs in with the new password.",
  })
  @ApiDataResponse(200, "MessageResponse", "Password changed")
  @ApiFailureResponses({
    400: "PASSWORD_RESET_TOKEN_INVALID for an expired, used, unknown or superseded link (the password or email changed since) or an inactive account; or a malformed body (token not 43 base64url characters, password shorter than 8 characters or longer than 72 bytes in UTF-8)",
    415: "Content-Type is not application/json (UNSUPPORTED_MEDIA_TYPE)",
    429: "More than 10 attempts a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
    503: "The link store is unreachable (PASSWORD_RESET_UNAVAILABLE); nothing was changed",
  })
  async confirm(
    @Body() body: PasswordResetConfirmDto,
    @Req() request: Request,
  ): Promise<{ message: string }> {
    await this.passwordReset.confirmReset(body, originOf(request));
    return { message: PASSWORD_RESET_DONE_MESSAGE };
  }
}
