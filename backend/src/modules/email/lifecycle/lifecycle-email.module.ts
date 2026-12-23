import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { frontendOrigin } from "../../users/frontend-origin";
import { EmailModule } from "../email.module";
import { EmailPreferencesController } from "./email-preferences.controller";
import { EmailPreferencesService } from "./email-preferences.service";
import { LifecycleEmailService } from "./lifecycle-email.service";
import { LifecycleLinks } from "./lifecycle-links";
import { UnsubscribeTokens } from "./unsubscribe-token";

const DEFAULT_API_PREFIX = "api/v1";

/**
 * Lifecycle service emails, the unsubscribe endpoint and email preferences. Kept apart from
 * EmailModule, which stays free of database access so any domain module can import it. Imports
 * no domain module either: it reads `users` and `user_subscriptions` with plain SQL.
 */
@Module({
  imports: [EmailModule],
  controllers: [EmailPreferencesController],
  providers: [
    {
      provide: UnsubscribeTokens,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new UnsubscribeTokens(config.get<string>("JWT_SECRET")),
    },
    {
      provide: LifecycleLinks,
      inject: [ConfigService, UnsubscribeTokens],
      useFactory: (config: ConfigService, tokens: UnsubscribeTokens) =>
        new LifecycleLinks(
          frontendOrigin(config),
          config.get<string>("API_PREFIX") ?? DEFAULT_API_PREFIX,
          tokens,
        ),
    },
    EmailPreferencesService,
    LifecycleEmailService,
  ],
})
export class LifecycleEmailModule {}
