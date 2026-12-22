import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { OpsAlertsService } from "./ops-alerts.service";

@Module({
  imports: [ConfigModule],
  providers: [OpsAlertsService],
  exports: [OpsAlertsService],
})
export class OpsAlertsModule {}
