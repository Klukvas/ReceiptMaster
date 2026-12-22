import { NestFactory } from "@nestjs/core";
import { ValidationPipe } from "@nestjs/common";
import { SwaggerModule } from "@nestjs/swagger";
import { ConfigService } from "@nestjs/config";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { EnvConfig } from "./config/env.schema";
import { trustReverseProxy } from "./config/trusted-proxy";
import { createOpenApiDocument } from "./openapi/openapi-document";
import { RejectUnsafeInputPipe } from "./common/pipes/reject-unsafe-input.pipe";
import { initSentry } from "./common/sentry";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  trustReverseProxy(app);

  // WebSocket adapter (Socket.IO)
  app.useWebSocketAdapter(new IoAdapter(app));

  const configService = app.get(ConfigService<EnvConfig>);
  initSentry(
    configService.get<string>("SENTRY_DSN"),
    configService.get<string>("SENTRY_RELEASE"),
  );
  const apiPrefix = configService.get("API_PREFIX");
  const port = configService.get("PORT");

  // NUL characters and absurdly deep JSON are refused first (RejectUnsafeInputPipe),
  // before the ValidationPipe's recursive walk or the database could fail on them.
  // Global validation — whitelist strips unknown properties silently.
  // forbidNonWhitelisted is NOT used because multiple @Query() DTOs
  // (e.g. PaginationDto + DateRangeDto) each receive all query params
  // and would reject each other's fields.
  app.useGlobalPipes(
    new RejectUnsafeInputPipe(),
    new ValidationPipe({
      transform: true,
      whitelist: true,
    }),
  );

  // API prefix (исключаем Telegram webhook)
  app.setGlobalPrefix(apiPrefix, {
    exclude: ["tg/webhook", "tg/order", "creem/webhook"],
  });

  // CORS - configure via CORS_ORIGINS env variable (comma-separated list)
  const corsOriginsEnv = configService.get("CORS_ORIGINS");
  const corsOrigins = corsOriginsEnv
    ? corsOriginsEnv.split(",").map((origin: string) => origin.trim())
    : [
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:3000",
      ];

  app.enableCors({
    origin: corsOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-API-Key",
      "Idempotency-Key",
    ],
    credentials: true,
  });

  // Handle favicon.ico requests
  app.use("/favicon.ico", (req, res) => {
    res.status(204).end();
  });

  // Swagger documentation (same definition as the committed backend/openapi.json)
  SwaggerModule.setup(`${apiPrefix}/docs`, app, createOpenApiDocument(app));

  await app.listen(port);
}

bootstrap();
