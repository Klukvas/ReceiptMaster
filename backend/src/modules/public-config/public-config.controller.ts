import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ThrottlerGuard } from "@nestjs/throttler";
import { canonicalSentryDsn } from "../../common/sentry";
import { EnvConfig } from "../../config/env.schema";
import {
  EMAIL_ENV_KEYS,
  type EmailEnv,
  resolveEmailConfig,
} from "../email/email.config";

const nullableString = { type: "string", nullable: true } as const;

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
      required: [
        "sentryDsn",
        "cfBeaconToken",
        "release",
        "attributionEnabled",
        "googleSignIn",
        "emailLive",
        "metaPixelId",
        "googleTagId",
        "googleAdsSignupLabel",
      ],
      properties: {
        sentryDsn: nullableString,
        cfBeaconToken: nullableString,
        release: nullableString,
        attributionEnabled: { type: "boolean" },
        googleSignIn: {
          type: "boolean",
          description:
            "Both Google OAuth keys are set; otherwise its routes 404",
        },
        emailLive: {
          type: "boolean",
          description:
            "Transactional email is configured, so a password-reset link can arrive",
        },
        metaPixelId: nullableString,
        googleTagId: nullableString,
        googleAdsSignupLabel: nullableString,
      },
    },
  })
  @ApiResponse({ status: 429, description: "Too many requests" })
  getPublicConfig() {
    return {
      sentryDsn: canonicalSentryDsn(
        this.config.get<string>("SENTRY_FRONTEND_DSN"),
      ),
      cfBeaconToken: this.setting("CF_BEACON_TOKEN"),
      release: this.setting("SENTRY_RELEASE"),
      attributionEnabled:
        this.config.get<boolean>("ATTRIBUTION_ENABLED") === true,
      googleSignIn:
        this.setting("GOOGLE_OAUTH_CLIENT_ID") !== null &&
        this.setting("GOOGLE_OAUTH_CLIENT_SECRET") !== null,
      emailLive: this.isEmailLive(),
      metaPixelId: this.setting("META_PIXEL_ID"),
      googleTagId: this.setting("GOOGLE_TAG_ID"),
      googleAdsSignupLabel: this.setting("GOOGLE_ADS_SIGNUP_LABEL"),
    };
  }

  private setting(key: keyof EnvConfig): string | null {
    const value = this.config.get<unknown>(key);
    return typeof value === "string" ? value.trim() || null : null;
  }

  // The same rule the email sender uses to leave dormant, so the UI never offers a reset link
  // that cannot be sent.
  private isEmailLive(): boolean {
    const env: EmailEnv = Object.fromEntries(
      EMAIL_ENV_KEYS.map((key) => [key, this.setting(key) ?? undefined]),
    );
    return resolveEmailConfig(env).config.status === "enabled";
  }
}
