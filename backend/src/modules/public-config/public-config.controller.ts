import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { canonicalSentryDsn } from "../../common/sentry";
import { EnvConfig } from "../../config/env.schema";

@ApiTags("public-config")
@Controller("public-config")
@UseGuards(ThrottlerGuard)
export class PublicConfigController {
  constructor(private readonly config: ConfigService<EnvConfig>) {}

  @Get()
  @Header("Cache-Control", "public, max-age=300")
  @ApiOperation({ summary: "Get public browser configuration (no auth)" })
  @ApiResponse({
    status: 200,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["sentryDsn", "cfBeaconToken", "release", "attributionEnabled"],
      properties: {
        sentryDsn: { type: "string", nullable: true },
        cfBeaconToken: { type: "string", nullable: true },
        release: { type: "string", nullable: true },
        attributionEnabled: { type: "boolean" },
      },
    },
  })
  @ApiResponse({ status: 429, description: "Too many requests" })
  getPublicConfig() {
    return {
      sentryDsn: canonicalSentryDsn(
        this.config.get<string>("SENTRY_FRONTEND_DSN"),
      ),
      cfBeaconToken: this.config.get<string>("CF_BEACON_TOKEN")?.trim() || null,
      release: this.config.get<string>("SENTRY_RELEASE")?.trim() || null,
      attributionEnabled:
        this.config.get<boolean>("ATTRIBUTION_ENABLED") === true,
    };
  }
}
