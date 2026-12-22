import { DataSource } from "typeorm";
import { OpsAlertsService } from "../../common/ops-alerts/ops-alerts.service";
import { registerReceiptAlerts } from "./receipt-failure";
import { OpsAlertsModule } from "../../common/ops-alerts/ops-alerts.module";
import { DocumentArtifact } from "./entities/document-artifact.entity";
import { DocumentArtifactsService } from "./services/document-artifacts.service";
import { DocumentStorageMaintenanceService } from "./services/document-storage-maintenance.service";
import { DocumentRenderService } from "./services/document-render.service";
import { ReceiptSnapshotService } from "./services/receipt-snapshot.service";
import { ReceiptArtifactService } from "./services/receipt-artifact.service";
import { DocumentPreviewController } from "./document-preview.controller";
import { Module } from "@nestjs/common";
import { InjectDataSource, TypeOrmModule } from "@nestjs/typeorm";
import { BullModule } from "@nestjs/bullmq";
import { JwtModule } from "@nestjs/jwt";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { ReceiptsService } from "./receipts.service";
import { ReceiptsController } from "./receipts.controller";
import { DocumentNumberingController } from "./document-numbering.controller";
import { DocumentNumberingService } from "./document-numbering.service";
import { PublicReceiptsController } from "./public-receipts.controller";
import { PublicToolsController } from "./public-tools/public-tools.controller";
import { PublicToolLimiter } from "./public-tools/public-tool-limiter";
import { PublicToolsThrottlerGuard } from "./public-tools/public-tools-throttler.guard";
import { PdfTestController } from "./controllers/pdf-test.controller";
import { PdfGeneratorService } from "./services/pdf-generator.service";
import { TemplateService } from "./services/template.service";
import { PlaywrightPdfGenerator } from "./services/playwright-pdf-generator.service";
import { Receipt } from "./entities/receipt.entity";
import { Order } from "../orders/entities/order.entity";
import { PdfStorageService } from "../../common/services/pdf-storage.service";
import { SettingsModule } from "../settings/settings.module";
import {
  ReceiptGenerationProcessor,
  RECEIPT_GENERATION_QUEUE,
} from "./receipt-generation.processor";
import {
  RECEIPT_PUBLISHER_FACTORY,
  createReceiptPublisherFactory,
} from "./receipt-publisher";
import { ReceiptOutboxService } from "./receipt-outbox.service";
import { ReceiptGenerationOutbox } from "./entities/receipt-generation-outbox.entity";
import { ReceiptsGateway } from "./receipts.gateway";
import { User } from "../users/entities/user.entity";

@Module({
  imports: [
    OpsAlertsModule,
    TypeOrmModule.forFeature([
      Receipt,
      Order,
      ReceiptGenerationOutbox,
      DocumentArtifact,
      User,
    ]),
    BullModule.registerQueue({ name: RECEIPT_GENERATION_QUEUE }),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (configService: ConfigService) => ({
        secret: configService.get<string>("JWT_SECRET"),
      }),
      inject: [ConfigService],
    }),
    SettingsModule,
  ],
  controllers: [
    PublicToolsController,
    ReceiptsController,
    DocumentPreviewController,
    PublicReceiptsController,
    PdfTestController,
    DocumentNumberingController,
  ],
  providers: [
    PublicToolLimiter,
    PublicToolsThrottlerGuard,
    ReceiptsService,
    DocumentNumberingService,
    DocumentRenderService,
    ReceiptSnapshotService,
    ReceiptArtifactService,
    DocumentArtifactsService,
    DocumentStorageMaintenanceService,
    ReceiptOutboxService,
    {
      provide: RECEIPT_PUBLISHER_FACTORY,
      inject: [ConfigService],
      useFactory: createReceiptPublisherFactory,
    },
    PdfGeneratorService,
    TemplateService,
    PlaywrightPdfGenerator,
    PdfStorageService,
    ReceiptGenerationProcessor,
    ReceiptsGateway,
  ],
  exports: [ReceiptsService],
})
export class ReceiptsModule {
  constructor(@InjectDataSource() db: DataSource, alerts: OpsAlertsService) {
    registerReceiptAlerts(db, alerts);
  }
}
