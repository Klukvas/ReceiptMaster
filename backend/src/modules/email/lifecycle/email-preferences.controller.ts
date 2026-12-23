import {
  Body,
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import { IsBoolean } from "class-validator";
import {
  ApiDataResponse,
  ApiFailureResponses,
} from "../../../openapi/api-docs.decorators";
import { JwtAuthGuard } from "../../users/guards/jwt-auth.guard";
import {
  type EmailPreferences,
  EmailPreferencesService,
} from "./email-preferences.service";

export const UNSUBSCRIBE_DONE_MESSAGE =
  "If the link was valid, reminders about the trial are now switched off.";

export class UpdateEmailPreferencesDto {
  @ApiProperty({
    description:
      "true switches trial reminders off; failed-payment emails are always sent",
  })
  @IsBoolean()
  lifecycleOptOut: boolean;
}

const PREFERENCES_SCHEMA = {
  type: "object",
  properties: { lifecycleOptOut: { type: "boolean" } },
  required: ["lifecycleOptOut"],
};

const tokenFrom = (query: unknown, body: unknown): unknown => {
  const fromBody =
    typeof body === "object" && body !== null && "token" in body
      ? (body as { token: unknown }).token
      : undefined;
  return fromBody ?? query;
};

@ApiTags("email")
@Controller("email")
export class EmailPreferencesController {
  constructor(private readonly preferences: EmailPreferencesService) {}

  @Get("preferences")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({ summary: "Read the account's email preferences" })
  @ApiOkResponse({ schema: PREFERENCES_SCHEMA })
  get(@Request() req: { user: { id: string } }): Promise<EmailPreferences> {
    return this.preferences.get(req.user.id);
  }

  @Patch("preferences")
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth("bearer")
  @ApiOperation({ summary: "Switch trial reminder emails off or on" })
  @ApiOkResponse({ schema: PREFERENCES_SCHEMA })
  @ApiFailureResponses({ 400: "lifecycleOptOut missing or not a boolean" })
  update(
    @Request() req: { user: { id: string } },
    @Body() body: UpdateEmailPreferencesDto,
  ): Promise<EmailPreferences> {
    return this.preferences.update(req.user.id, body);
  }

  /**
   * Public. Takes the token from the body (`{ token }` from the /unsubscribe page) or from the
   * `t` query parameter (RFC 8058 one-click: a mail client POSTs `List-Unsubscribe=One-Click`
   * form-encoded to the URL in the List-Unsubscribe header). The body is read untyped on
   * purpose: a malformed token must get the same answer as a valid one.
   */
  @Post("unsubscribe")
  @HttpCode(202)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @ApiOperation({
    summary: "Switch trial reminders off with an unsubscribe link token",
    description:
      "Always the same 202 body, whether the token is valid, invalid, repeated or missing. Accepts application/json `{ token }` and RFC 8058 one-click application/x-www-form-urlencoded `List-Unsubscribe=One-Click` with the token in `?t=`. Returns no account data.",
  })
  @ApiDataResponse(202, "MessageResponse", "Accepted")
  @ApiFailureResponses({
    429: "More than 10 requests a minute from this client IP (RATE_LIMITED, with retryAfterSeconds)",
  })
  async unsubscribe(
    @Query("t") queryToken: unknown,
    @Body() body: unknown,
  ): Promise<{ message: string }> {
    await this.preferences.unsubscribe(tokenFrom(queryToken, body));
    return { message: UNSUBSCRIBE_DONE_MESSAGE };
  }
}
