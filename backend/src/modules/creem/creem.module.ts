import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { OpsAlertsModule } from "../../common/ops-alerts/ops-alerts.module";
import { CreemController } from "./creem.controller";
import { CreemService } from "./creem.service";
import { CreemClient } from "./creem.client";
import { UserSubscription } from "../subscription/entities/user-subscription.entity";

@Module({
  imports: [OpsAlertsModule, TypeOrmModule.forFeature([UserSubscription])],
  controllers: [CreemController],
  providers: [CreemService, CreemClient],
  exports: [CreemService],
})
export class CreemModule {}
