import { Test } from "@nestjs/testing";
import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestExpressApplication } from "@nestjs/platform-express";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ThrottlerModule } from "@nestjs/throttler";
import * as request from "supertest";
import { GlobalExceptionFilter } from "../../common/filters/GlobalExceptionFilter";
import { AuditLogService } from "../../common/services/audit-log.service";
import { trustReverseProxy } from "../../config/trusted-proxy";
import { EMAIL_SENDER } from "../email/email.types";
import { User } from "./entities/user.entity";
import {
  PASSWORD_RESET_DONE_MESSAGE,
  PASSWORD_RESET_REQUESTED_MESSAGE,
  PasswordResetController,
} from "./password-reset.controller";
import {
  InMemoryResetStore,
  RESET_PASSWORD_HASH,
  RESET_USER_EMAIL,
  RESET_USER_ID,
  capturingSender,
  flushDetached,
  tokenFromResetEmail,
} from "./password-reset.fixtures";
import { ResetRateLimitKeys } from "./password-reset-rate-limit";
import { PasswordResetService } from "./password-reset.service";
import { PasswordResetStore } from "./password-reset-store";
import { newResetToken } from "./password-reset-token";
import { UsersService } from "./users.service";

const activeAccount = {
  id: RESET_USER_ID,
  email: RESET_USER_EMAIL,
  password: RESET_PASSWORD_HASH,
  isActive: true,
};

const bumpChain = () => ({
  update: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  returning: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue({ raw: [{ token_version: 2 }] }),
});

// The real throttler, proxy trust, validation and exception filter in front of the real
// service; only Redis, PostgreSQL and the email provider are replaced.
describe("password reset over HTTP", () => {
  let app: NestExpressApplication;
  const store = new InMemoryResetStore();
  const sender = capturingSender();
  const lookup = jest.fn();
  const lockedRow = jest.fn();
  const txManager = {
    findOne: lockedRow,
    update: jest.fn(),
    createQueryBuilder: jest.fn(bumpChain),
  };
  const users = {
    findOne: lookup,
    manager: { transaction: jest.fn((work) => work(txManager)) },
  };
  /** Every setting, JWT_SECRET included, reads as this one value in this module. */
  const configValue = "https://app.example.test";
  let nextClient = 1;
  /** A fresh client address, so each case starts with an untouched per-IP budget. */
  const newClient = () => `203.0.113.${nextClient++}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 30 }])],
      controllers: [PasswordResetController],
      providers: [
        PasswordResetService,
        { provide: getRepositoryToken(User), useValue: users },
        { provide: PasswordResetStore, useValue: store.asStore() },
        {
          provide: UsersService,
          useValue: { revokeAllUserTokens: jest.fn() },
        },
        { provide: AuditLogService, useValue: { log: jest.fn() } },
        {
          provide: ConfigService,
          useValue: { get: () => configValue },
        },
        { provide: EMAIL_SENDER, useValue: sender },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    trustReverseProxy(app);
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });

  afterAll(async () => app.close());

  beforeEach(() => {
    store.records.clear();
    store.counters.clear();
    store.down = false;
    sender.enabled = true;
    sender.sent.length = 0;
    lookup.mockReset().mockResolvedValue(activeAccount);
    lockedRow.mockReset().mockResolvedValue(activeAccount);
  });

  /** The response, once the detached part of the request (store, render, send) has run. */
  const requestReset = async (client: string, body: object = {}) => {
    const response = await request(app.getHttpServer())
      .post("/auth/password-reset/request")
      .set("X-Forwarded-For", client)
      .send({ email: RESET_USER_EMAIL, locale: "en", ...body });
    await flushDetached();
    return response;
  };

  const confirmReset = (client: string, token: string) =>
    request(app.getHttpServer())
      .post("/auth/password-reset/confirm")
      .set("X-Forwarded-For", client)
      .send({ token, password: "brand-new-password-1" });

  describe("POST /auth/password-reset/request", () => {
    const expected = { message: PASSWORD_RESET_REQUESTED_MESSAGE };

    it("answers 202 with the same body for every kind of address and outage", async () => {
      const scenarios: Array<[string, () => void]> = [
        ["unknown address", () => lookup.mockResolvedValue(null)],
        [
          "inactive account",
          () => lookup.mockResolvedValue({ ...activeAccount, isActive: false }),
        ],
        ["email dormant", () => (sender.enabled = false)],
        ["Redis down", () => (store.down = true)],
        [
          "account lookup failure",
          () => lookup.mockRejectedValue(new Error("db down")),
        ],
      ];
      const known = await requestReset(newClient());
      expect(known.status).toBe(202);
      expect(known.body).toEqual(expected);
      expect(sender.sent).toHaveLength(1);

      for (const [label, arrange] of scenarios) {
        sender.sent.length = 0;
        sender.enabled = true;
        store.down = false;
        lookup.mockReset().mockResolvedValue(activeAccount);
        arrange();
        const response = await requestReset(newClient());
        expect({ label, status: response.status, body: response.body }).toEqual(
          { label, status: 202, body: expected },
        );
        expect(sender.sent).toHaveLength(0);
      }
    });

    it("answers the same 202 above the per-address hourly limit, sending nothing more", async () => {
      for (let i = 0; i < 3; i++) {
        expect((await requestReset(newClient())).status).toBe(202);
      }
      const limited = await requestReset(newClient());

      expect(limited.status).toBe(202);
      expect(limited.body).toEqual(expected);
      expect(sender.sent).toHaveLength(3);
    });

    it("answers the same 202 above 20 requests a day from the client IP the throttler sees", async () => {
      const client = newClient();
      const ipKey = new ResetRateLimitKeys(configValue).forIp(client);
      store.counters.set(`ip:24h:${ipKey}`, 20);

      const limited = await requestReset(client);

      expect(limited.status).toBe(202);
      expect(limited.body).toEqual(expected);
      expect(sender.sent).toHaveLength(0);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect((await requestReset(newClient())).status).toBe(202);
      expect(sender.sent).toHaveLength(1);
    });

    it("answers a client's 6th request within a minute with 429 RATE_LIMITED", async () => {
      const client = newClient();
      for (let i = 0; i < 5; i++) {
        expect((await requestReset(client)).status).toBe(202);
      }

      const response = await requestReset(client);

      expect(response.status).toBe(429);
      expect(response.body).toMatchObject({
        errorCode: "RATE_LIMITED",
        retryAfterSeconds: expect.any(Number),
      });
      expect((await requestReset(newClient())).status).toBe(202);
    });

    it.each([
      [
        "a form post",
        "application/x-www-form-urlencoded",
        "email=a%40b.example",
      ],
      ["plain text", "text/plain", JSON.stringify({ email: RESET_USER_EMAIL })],
    ])(
      "refuses %s with 415 before doing anything",
      async (_label, contentType, body) => {
        const response = await request(app.getHttpServer())
          .post("/auth/password-reset/request")
          .set("X-Forwarded-For", newClient())
          .set("Content-Type", contentType)
          .send(body);

        expect(response.status).toBe(415);
        expect(response.body).toEqual({
          error: "Content-Type must be application/json",
          errorCode: "UNSUPPORTED_MEDIA_TYPE",
        });
        expect(store.counters.size).toBe(0);
      },
    );

    it.each([
      ["a missing email", { email: undefined }],
      ["a malformed email", { email: "not-an-email" }],
      ["an over-long email", { email: `${"a".repeat(250)}@b.example` }],
      ["an unknown locale", { locale: "de" }],
    ])("answers 400 for %s", async (_label, body) => {
      const response = await requestReset(newClient(), body);

      expect(response.status).toBe(400);
      expect(store.counters.size).toBe(0);
    });
  });

  describe("POST /auth/password-reset/confirm", () => {
    const issueToken = async (): Promise<string> => {
      await requestReset(newClient());
      return tokenFromResetEmail(sender.sent[sender.sent.length - 1]);
    };

    const invalidBody = {
      error:
        "This password reset link is invalid or has expired. Request a new one.",
      errorCode: "PASSWORD_RESET_TOKEN_INVALID",
    };

    it("changes the password once: 200, then 400 PASSWORD_RESET_TOKEN_INVALID", async () => {
      const token = await issueToken();

      const first = await confirmReset(newClient(), token);
      const second = await confirmReset(newClient(), token);

      expect(first.status).toBe(200);
      expect(first.body).toEqual({ message: PASSWORD_RESET_DONE_MESSAGE });
      expect(second.status).toBe(400);
      expect(second.body).toEqual(invalidBody);
    });

    it("answers a well-formed but unknown token with the same 400", async () => {
      const response = await confirmReset(newClient(), newResetToken());

      expect(response.status).toBe(400);
      expect(response.body).toEqual(invalidBody);
    });

    it("lets exactly one of two concurrent confirms through", async () => {
      const token = await issueToken();

      const statuses = (
        await Promise.all([
          confirmReset(newClient(), token),
          confirmReset(newClient(), token),
        ])
      ).map((response) => response.status);

      expect(statuses.sort()).toEqual([200, 400]);
    });

    it("fails closed with 503 when Redis is down", async () => {
      const token = await issueToken();
      store.down = true;

      const response = await confirmReset(newClient(), token);

      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        error:
          "Password reset is temporarily unavailable. Try again in a few minutes.",
        errorCode: "PASSWORD_RESET_UNAVAILABLE",
      });
    });

    it.each([
      ["a short token", { token: "abc" }],
      ["a too short password", { password: "short" }],
      ["a password over 72 bytes", { password: "п".repeat(37) }],
    ])("answers 400 for %s", async (_label, body) => {
      const response = await request(app.getHttpServer())
        .post("/auth/password-reset/confirm")
        .set("X-Forwarded-For", newClient())
        .send({
          token: newResetToken(),
          password: "brand-new-password-1",
          ...body,
        });

      expect(response.status).toBe(400);
    });

    it("refuses a form post with 415", async () => {
      const response = await request(app.getHttpServer())
        .post("/auth/password-reset/confirm")
        .set("X-Forwarded-For", newClient())
        .type("form")
        .send({ token: newResetToken(), password: "brand-new-password-1" });

      expect(response.status).toBe(415);
    });

    it("answers a client's 11th confirm within a minute with 429", async () => {
      const client = newClient();
      for (let i = 0; i < 10; i++) {
        expect((await confirmReset(client, newResetToken())).status).toBe(400);
      }

      const response = await confirmReset(client, newResetToken());

      expect(response.status).toBe(429);
      expect(response.body.errorCode).toBe("RATE_LIMITED");
    });
  });
});
