import { Test } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { getRepositoryToken } from "@nestjs/typeorm";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import { ThrottlerGuard } from "@nestjs/throttler";
import * as request from "supertest";
import { CreemController } from "./creem.controller";
import { CreemService } from "./creem.service";
import { CreemClient } from "./creem.client";
import { SubscriptionController } from "../subscription/subscription.controller";
import { SubscriptionService } from "../subscription/subscription.service";
import { UserSubscription } from "../subscription/entities/user-subscription.entity";
import { JwtAuthGuard } from "../users/guards/jwt-auth.guard";
import { UserThrottlerGuard } from "../../common/guards/user-throttler.guard";
import { TrialService } from "../subscription/trial/trial.service";
import { GlobalExceptionFilter } from "../../common/filters/GlobalExceptionFilter";

describe("billing disabled HTTP boundary", () => {
  let app: INestApplication;
  const repository = {
    findOne: jest.fn(),
    update: jest.fn(),
    createQueryBuilder: jest.fn(),
  };
  const trials = {
    grant: jest
      .fn()
      .mockResolvedValue({ outcome: "granted", endsAt: new Date() }),
  };
  const paidStatus = {
    plan: "business",
    billingStatus: "active",
    hasBillingSubscription: true,
    usage: { productsCount: 12, ordersThisMonth: 25 },
    limits: {
      maxProducts: null,
      maxOrdersPerMonth: null,
      allowedTemplateIds: null,
    },
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CreemController, SubscriptionController],
      providers: [
        CreemService,
        CreemClient,
        { provide: ConfigService, useValue: { get: () => false } },
        { provide: getRepositoryToken(UserSubscription), useValue: repository },
        {
          provide: SubscriptionService,
          useValue: { getStatus: async () => paidStatus },
        },
        { provide: TrialService, useValue: trials },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context) => {
          context.switchToHttp().getRequest().user = {
            id: "11111111-1111-4111-8111-111111111111",
            email: "fixture@example.test",
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication({ rawBody: true });
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });
  afterAll(async () => app.close());
  it("reports the public capability while preserving subscription reads", async () => {
    expect(
      (await request(app.getHttpServer()).get("/billing/config")).body,
    ).toEqual({ billingEnabled: false });
    const response = await request(app.getHttpServer()).get(
      "/subscription/status",
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual(paidStatus);
  });
  it.each(["/subscription/checkout", "/subscription/portal", "/creem/webhook"])(
    "rejects %s without touching subscription data",
    async (path) => {
      const response = await request(app.getHttpServer())
        .post(path)
        .send({ plan: "pro" });
      expect(response.status).toBe(503);
      expect(response.body.errorCode).toBe("BILLING_DISABLED");
      expect(repository.findOne).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
      expect(repository.createQueryBuilder).not.toHaveBeenCalled();
    },
  );
  it("refuses a malformed promo code before reaching billing", async () => {
    for (const discountCode of ["", "with space", "x".repeat(65), "<script>"]) {
      const response = await request(app.getHttpServer())
        .post("/subscription/checkout")
        .send({ plan: "pro", discountCode });
      expect(response.status).toBe(400);
    }
    expect(repository.findOne).not.toHaveBeenCalled();
  });
  it("starts the own trial whether or not payments are on", async () => {
    const response = await request(app.getHttpServer()).post(
      "/subscription/trial",
    );
    expect(response.status).toBe(200);
    expect(trials.grant).toHaveBeenCalledWith(
      "11111111-1111-4111-8111-111111111111",
      expect.any(String),
    );
  });
});
