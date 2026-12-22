import { ConfigService } from "@nestjs/config";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import * as request from "supertest";
import { PublicConfigController } from "./public-config.controller";

describe("GET /api/v1/public-config", () => {
  let app: NestExpressApplication;
  const get = jest.fn();
  const privateSettings = {
    SENTRY_DSN: "https://private@o1.ingest.de.sentry.io/1",
    OPS_TELEGRAM_BOT_TOKEN: "private-bot",
    OPS_TELEGRAM_CHAT_ID: "private-chat",
  };
  const dormant = {
    sentryDsn: null,
    cfBeaconToken: null,
    release: null,
    attributionEnabled: false,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 30 }])],
      controllers: [PublicConfigController],
      providers: [{ provide: ConfigService, useValue: { get } }],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    app.setGlobalPrefix("api/v1");
    await app.init();
  });

  afterAll(async () => app.close());

  async function fetchConfig(settings: Record<string, string | boolean>) {
    const config = { ...privateSettings, ...settings };
    get.mockImplementation((key: string) => config[key]);
    const response = await request(app.getHttpServer())
      .get("/api/v1/public-config")
      .expect(200)
      .expect("Cache-Control", "public, max-age=300")
      .expect("X-RateLimit-Limit", "30");
    for (const value of Object.values(privateSettings)) {
      expect(response.text).not.toContain(value);
    }
    return response.body;
  }

  it("returns only public settings without credentials", async () => {
    const sentryDsn = "https://public@o1.ingest.de.sentry.io/2";
    const release = "a".repeat(40);
    expect(
      await fetchConfig({
        SENTRY_FRONTEND_DSN: sentryDsn,
        CF_BEACON_TOKEN: " beacon ",
        SENTRY_RELEASE: release,
        ATTRIBUTION_ENABLED: true,
      }),
    ).toStrictEqual({
      sentryDsn,
      cfBeaconToken: "beacon",
      release,
      attributionEnabled: true,
    });
  });

  it("never falls back to the backend DSN", async () => {
    expect(await fetchConfig({})).toStrictEqual(dormant);
  });

  it("returns a valid EU DSN in canonical form", async () => {
    expect(
      await fetchConfig({
        SENTRY_FRONTEND_DSN: " HTTPS://Key123@O1.INGEST.DE.SENTRY.IO:443/2 ",
      }),
    ).toStrictEqual({
      ...dormant,
      sentryDsn: "https://Key123@o1.ingest.de.sentry.io/2",
    });
  });

  it.each([
    "",
    "bad url",
    "https://public:secret@o1.ingest.de.sentry.io/2",
    "https://public@o1.ingest.de.sentry.io/2?token=secret",
    "https://public@o1.ingest.de.sentry.io/2#secret",
    "https://public@o1.ingest.us.sentry.io/2",
    "http://public@o1.ingest.de.sentry.io/2",
    "https://o1.ingest.de.sentry.io/2",
    "https://public@o1.ingest.de.sentry.io:8443/2",
    "https://public@o1.ingest.de.sentry.io/",
    "https://public@o1.ingest.de.sentry.io/project",
  ])("disables an invalid frontend DSN %p", async (dsn) => {
    expect(
      await fetchConfig({
        SENTRY_FRONTEND_DSN: dsn,
        CF_BEACON_TOKEN: "  ",
        SENTRY_RELEASE: " ",
        ATTRIBUTION_ENABLED: false,
      }),
    ).toStrictEqual(dormant);
  });
});
