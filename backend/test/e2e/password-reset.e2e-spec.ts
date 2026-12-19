import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getDataSourceToken } from "@nestjs/typeorm";
import { randomUUID } from "crypto";
import Redis from "ioredis";
import * as request from "supertest";
import { DataSource } from "typeorm";
import {
  EMAIL_SENDER,
  type EmailMessage,
  type EmailSender,
} from "../../src/modules/email/email.types";
import { PASSWORD_RESET_REDIS } from "../../src/modules/users/password-reset-redis";
import { ResetRateLimitKeys } from "../../src/modules/users/password-reset-rate-limit";
import {
  PasswordResetStore,
  RATE_KEY_PREFIX,
} from "../../src/modules/users/password-reset-store";
import { cleanDatabase } from "../helpers/db-cleanup";
import {
  authHeader,
  closeTestApp,
  createTestApp,
  loginUser,
  registerUser,
} from "../helpers/test-app";

// Password reset, the welcome email and the email-change rules that retire reset links.
describe("Account emails (e2e)", () => {
  let app: INestApplication;
  let server: Awaited<ReturnType<typeof createTestApp>>["server"];

  beforeAll(async () => {
    const ctx = await createTestApp();
    app = ctx.app;
    server = ctx.server;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  beforeEach(async () => {
    await cleanDatabase(app);
  });

  describe("PATCH /api/v1/auth/profile email change", () => {
    it("refuses an email change without the current password", async () => {
      const auth = await registerUser(
        server,
        "nopw@example.com",
        "password123",
      );

      const res = await request(server)
        .patch("/api/v1/auth/profile")
        .set(authHeader(auth.access_token))
        .send({ email: "stolen@example.com" })
        .expect(400);

      expect(res.body).toEqual({
        error:
          "Validation error for currentPassword: Current password is required to change the email",
        errorCode: "VALIDATION_ERROR",
      });
      await loginUser(server, "nopw@example.com", "password123");
    });

    it("answers a wrong current password exactly as change-password does", async () => {
      const auth = await registerUser(
        server,
        "wrongpw@example.com",
        "password123",
      );

      const profile = await request(server)
        .patch("/api/v1/auth/profile")
        .set(authHeader(auth.access_token))
        .send({ email: "stolen@example.com", currentPassword: "not-it-123" });
      const changePassword = await request(server)
        .post("/api/v1/auth/change-password")
        .set(authHeader(auth.access_token))
        .send({
          currentPassword: "not-it-123",
          newPassword: "newpass123",
          confirmPassword: "newpass123",
        });

      expect(profile.status).toBe(400);
      expect(changePassword.status).toBe(400);
      expect(profile.body).toEqual(changePassword.body);
      expect(profile.body).toEqual({
        error:
          "Validation error for currentPassword: Current password is incorrect",
        errorCode: "VALIDATION_ERROR",
      });
      await loginUser(server, "wrongpw@example.com", "password123");
    });

    it("keeps the same email (in any casing) without the current password", async () => {
      const auth = await registerUser(
        server,
        "same@example.com",
        "password123",
      );

      const res = await request(server)
        .patch("/api/v1/auth/profile")
        .set(authHeader(auth.access_token))
        .send({ email: "Same@Example.com" })
        .expect(200);

      expect(res.body.email).toBe("same@example.com");
    });
  });

  describe("account emails", () => {
    const RESET_ACCEPTED = {
      message:
        "If an account with this email exists, we have sent it a link to reset the password.",
    };
    const RESET_TOKEN_INVALID = {
      error:
        "This password reset link is invalid or has expired. Request a new one.",
      errorCode: "PASSWORD_RESET_TOKEN_INVALID",
    };
    let sent: EmailMessage[];
    let sender: EmailSender;

    // The per-address counters live in Redis, which outlives the database between runs
    // (CI runs this suite twice): every address here is new to Redis.
    const freshEmail = (name: string) =>
      `${name}-${randomUUID().slice(0, 8)}@example.com`;

    /**
     * Exactly the per-IP daily counters this suite's loopback client creates, built with the
     * code's own key helper: never a pattern scan that could reach anyone else's counters.
     */
    const loopbackIpCounterKeys = (): string[] => {
      const keys = new ResetRateLimitKeys(
        app.get(ConfigService).get<string>("JWT_SECRET"),
      );
      // "::ffff:127.0.0.1" keys as 127.0.0.1, so these two cover every loopback form.
      return ["127.0.0.1", "::1"].flatMap((loopback) =>
        keys
          .checksFor("loopback@example.com", loopback)
          .filter(({ name }) => name === "perIpDaily")
          .map(({ key }) => RATE_KEY_PREFIX + key),
      );
    };

    /** Polls for something written after the response (detached sends, audit rows). */
    const eventually = async <T>(
      read: () => Promise<T> | T,
      isDone: (value: T) => boolean,
    ): Promise<T> => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const value = await read();
        if (isDone(value)) return value;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return read();
    };

    const resetEmailsTo = (email: string) =>
      sent.filter(
        (message) =>
          message.kind === "password_reset" && message.to.email === email,
      );

    const requestReset = (email: string) =>
      request(server)
        .post("/api/v1/auth/password-reset/request")
        .send({ email, locale: "uk" });

    /** Requests a link and returns its token, read from the captured email. */
    const resetToken = async (email: string): Promise<string> => {
      const before = resetEmailsTo(email).length;
      await requestReset(email).expect(202);
      const emails = await eventually(
        () => resetEmailsTo(email),
        (found) => found.length > before,
      );
      const match = /#token=([A-Za-z0-9_-]{43})/.exec(
        emails[emails.length - 1].text,
      );
      if (!match) throw new Error("No reset link in the captured email");
      return match[1];
    };

    const confirmReset = (token: string, password = "reset-pass-123") =>
      request(server)
        .post("/api/v1/auth/password-reset/confirm")
        .send({ token, password });

    beforeEach(async () => {
      // Every request here comes from one loopback address, and Redis keeps counters across
      // runs: start each case with an untouched per-IP daily budget.
      const redis = app.get<Redis>(PASSWORD_RESET_REDIS);
      // Its own client queues nothing while connecting, so wait until it is ready.
      if (redis.status !== "ready")
        await new Promise((resolve) => redis.once("ready", resolve));
      await redis.del(...loopbackIpCounterKeys());
      sent = [];
      sender = app.get<EmailSender>(EMAIL_SENDER);
      // The suite has no provider keys (dormant); this stands in for a configured sender.
      jest.spyOn(sender, "isEnabled").mockReturnValue(true);
      jest.spyOn(sender, "send").mockImplementation(async (message) => {
        sent.push(message);
        return { status: "dormant" };
      });
    });

    afterEach(() => jest.restoreAllMocks());

    describe("password reset", () => {
      it("resets the password, signs every session out and issues no tokens", async () => {
        const email = freshEmail("reset-happy");
        const first = await registerUser(server, email, "old-pass-123");
        const second = await loginUser(server, email, "old-pass-123");
        const token = await resetToken(email);

        const res = await confirmReset(token, "new-pass-123").expect(200);

        expect(res.body).toEqual({
          message:
            "Your password has been changed. Sign in with the new password.",
        });
        for (const stale of [first.access_token, second.access_token]) {
          await request(server)
            .get("/api/v1/auth/profile")
            .set(authHeader(stale))
            .expect(401);
        }
        for (const stale of [first.refresh_token, second.refresh_token]) {
          await request(server)
            .post("/api/v1/auth/refresh")
            .send({ refresh_token: stale })
            .expect(401);
        }
        await request(server)
          .post("/api/v1/auth/login")
          .send({ email, password: "old-pass-123" })
          .expect(401);
        await loginUser(server, email, "new-pass-123");
      });

      it("answers an unknown address with the same 202 and sends nothing", async () => {
        const res = await requestReset(freshEmail("nobody")).expect(202);

        expect(res.body).toEqual(RESET_ACCEPTED);
        expect(sent.filter((m) => m.kind === "password_reset")).toEqual([]);
      });

      it("answers an inactive account with the same 202 and sends nothing", async () => {
        const email = freshEmail("inactive");
        const auth = await registerUser(server, email, "password123");
        await app
          .get<DataSource>(getDataSourceToken())
          .query(`UPDATE users SET "isActive" = false WHERE id = $1`, [
            auth.user.id,
          ]);

        const res = await requestReset(email).expect(202);

        expect(res.body).toEqual(RESET_ACCEPTED);
        expect(resetEmailsTo(email)).toEqual([]);
      });

      it("stores no link while email is dormant, with the same 202", async () => {
        const email = freshEmail("dormant");
        await registerUser(server, email, "password123");
        jest.spyOn(sender, "isEnabled").mockReturnValue(false);
        const save = jest.spyOn(app.get(PasswordResetStore), "save");

        const res = await requestReset(email).expect(202);

        expect(res.body).toEqual(RESET_ACCEPTED);
        expect(save).not.toHaveBeenCalled();
        expect(resetEmailsTo(email)).toEqual([]);
      });

      it("sends at most 3 links an hour to one address, answering 202 throughout", async () => {
        const email = freshEmail("limited");
        await registerUser(server, email, "password123");

        for (let i = 0; i < 4; i++) await requestReset(email).expect(202);

        expect(resetEmailsTo(email)).toHaveLength(3);
      });

      it("refuses a used, an unknown and a forged token alike", async () => {
        const email = freshEmail("single-use");
        await registerUser(server, email, "password123");
        const token = await resetToken(email);
        await confirmReset(token).expect(200);

        const reused = await confirmReset(token).expect(400);
        const unknown = await confirmReset("A".repeat(43)).expect(400);

        expect(reused.body).toEqual(RESET_TOKEN_INVALID);
        expect(unknown.body).toEqual(RESET_TOKEN_INVALID);
      });

      it("keeps two links valid at once; using one kills the other", async () => {
        const email = freshEmail("two-links");
        await registerUser(server, email, "password123");
        const older = await resetToken(email);
        const newer = await resetToken(email);

        await confirmReset(newer).expect(200);

        const res = await confirmReset(older).expect(400);
        expect(res.body).toEqual(RESET_TOKEN_INVALID);
      });

      it("lets exactly one of two concurrent confirms through", async () => {
        const email = freshEmail("race");
        await registerUser(server, email, "password123");
        const token = await resetToken(email);

        const statuses = (
          await Promise.all([confirmReset(token), confirmReset(token)])
        ).map((response) => response.status);

        expect(statuses.sort()).toEqual([200, 400]);
      });

      it("refuses a link once the password was changed since", async () => {
        const email = freshEmail("pw-changed");
        const auth = await registerUser(server, email, "password123");
        const token = await resetToken(email);
        await request(server)
          .post("/api/v1/auth/change-password")
          .set(authHeader(auth.access_token))
          .send({
            currentPassword: "password123",
            newPassword: "changed-123",
            confirmPassword: "changed-123",
          })
          .expect(201);

        const res = await confirmReset(token).expect(400);

        expect(res.body).toEqual(RESET_TOKEN_INVALID);
        await loginUser(server, email, "changed-123");
      });

      it("refuses a link once the email was changed since", async () => {
        const email = freshEmail("email-changed");
        const auth = await registerUser(server, email, "password123");
        const token = await resetToken(email);
        await request(server)
          .patch("/api/v1/auth/profile")
          .set(authHeader(auth.access_token))
          .send({
            email: freshEmail("moved"),
            currentPassword: "password123",
          })
          .expect(200);

        const res = await confirmReset(token).expect(400);

        expect(res.body).toEqual(RESET_TOKEN_INVALID);
      });

      it("keeps the token, the password and the typed address out of audit rows", async () => {
        const email = freshEmail("audit");
        const auth = await registerUser(server, email, "password123");
        const token = await resetToken(email);
        await confirmReset(token, "audited-pass-123").expect(200);
        const dataSource = app.get<DataSource>(getDataSourceToken());

        const rows = await eventually(
          () =>
            dataSource.query(
              `SELECT action, user_id, new_values::text AS new_values
                 FROM audit_logs WHERE entity_type = 'passwordreset'`,
            ) as Promise<Array<{ new_values: string | null }>>,
          (found) => found.length >= 2,
        );
        const resetEvent = await dataSource.query(
          `SELECT user_id FROM audit_logs WHERE action = 'PASSWORD_RESET'`,
        );

        expect(rows.length).toBeGreaterThanOrEqual(2);
        const stored = JSON.stringify(rows);
        expect(stored).not.toContain(token);
        expect(stored).not.toContain("audited-pass-123");
        expect(stored).not.toContain(email);
        expect(resetEvent).toEqual([{ user_id: auth.user.id }]);
      });
    });

    describe("welcome email", () => {
      it("sends one welcome email per new account, in the asked language", async () => {
        const email = freshEmail("welcome");

        const res = await request(server)
          .post("/api/v1/auth/register")
          .send({ email, password: "password123", locale: "ru" })
          .expect(201);

        const welcomes = await eventually(
          () => sent.filter((message) => message.kind === "welcome"),
          (found) => found.length > 0,
        );
        expect(welcomes).toHaveLength(1);
        expect(welcomes[0]).toMatchObject({
          locale: "ru",
          to: { email, userId: res.body.user.id },
          idempotencyKey: `welcome:${res.body.user.id}`,
        });
      });

      it("registers the account even when the email provider fails", async () => {
        jest
          .spyOn(sender, "send")
          .mockRejectedValue(new Error("provider down"));
        const email = freshEmail("welcome-fail");

        await request(server)
          .post("/api/v1/auth/register")
          .send({ email, password: "password123" })
          .expect(201);

        await loginUser(server, email, "password123");
      });

      it("refuses an unknown locale at registration", async () => {
        await request(server)
          .post("/api/v1/auth/register")
          .send({
            email: freshEmail("locale"),
            password: "password123",
            locale: "de",
          })
          .expect(400);
      });
    });
  });
});
