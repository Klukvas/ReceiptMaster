import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { OpsAlertsModule } from "../../../common/ops-alerts/ops-alerts.module";
import { TrialService } from "./trial.service";
import { TrialIpCounter } from "./trial-ip-counter";
import { trialRedisProvider } from "./trial-redis";

/**
 * The trial on its own, so registration (UsersModule) can grant it without importing the
 * subscription and billing modules, which keeps the module graph acyclic.
 */
@Module({
  imports: [ConfigModule, OpsAlertsModule],
  providers: [TrialService, TrialIpCounter, trialRedisProvider],
  exports: [TrialService],
})
export class TrialModule {}
