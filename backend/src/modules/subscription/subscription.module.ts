import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SubscriptionService } from "./subscription.service";
import { SubscriptionController } from "./subscription.controller";
import { UserSubscription } from "./entities/user-subscription.entity";
import { Product } from "../products/entities/product.entity";
import { Order } from "../orders/entities/order.entity";
import { CreemModule } from "../creem/creem.module";
import { TrialModule } from "./trial/trial.module";

@Module({
  imports: [
    TypeOrmModule.forFeature([UserSubscription, Product, Order]),
    CreemModule,
    TrialModule,
  ],
  controllers: [SubscriptionController],
  providers: [SubscriptionService],
  exports: [SubscriptionService],
})
export class SubscriptionModule {}
