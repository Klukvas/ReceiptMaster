import { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import * as request from "supertest";
import {
  createTestApp,
  closeTestApp,
  registerUser,
  loginUser,
  authHeader,
} from "../helpers/test-app";
import { cleanDatabase } from "../helpers/db-cleanup";

describe("Auth (e2e)", () => {
  let app: INestApplication;
  let server: any;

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

  describe("POST /api/v1/auth/register", () => {
    const valid = {
      utmSource: "pdf",
      utmMedium: "link",
      utmCampaign: "launch",
      utmContent: "footer",
      utmTerm: "tools",
      ref: "partner",
      referrerOrigin: "https://example.com",
      landingPath: "/tools",
    };
    const stored = {
      signup_utm_source: "pdf",
      signup_utm_medium: "link",
      signup_utm_campaign: "launch",
      signup_utm_content: "footer",
      signup_utm_term: "tools",
      signup_ref: "partner",
      signup_referrer_origin: "https://example.com",
      signup_landing_path: "/tools",
    };
    const empty = Object.fromEntries(
      Object.keys(stored).map((key) => [key, null]),
    );
    let deep: unknown = "ignored";
    for (let i = 0; i < 40; i++) deep = { nested: deep };

    it.each([
      { enabled: true, attribution: valid, expected: stored },
      { enabled: false, attribution: valid, expected: empty },
      { enabled: true, attribution: undefined, expected: empty },
      { enabled: false, attribution: "bad\u0000", expected: empty },
      { enabled: true, attribution: [{ ref: "x" }], expected: empty },
      {
        enabled: true,
        attribution: {
          ref: "partner",
          utmSource: "bad\u0000",
          utmMedium: deep,
          utmTerm: 42,
          utmCampaign: "x".repeat(129),
          referrerOrigin: "https://example.com/path",
          landingPath: "/tools?key=value",
          "unknown\u0000": "ignored",
        },
        expected: { ...empty, signup_ref: "partner" },
      },
    ])(
      "keeps signup private with flag $enabled (case $#)",
      async ({ enabled, attribution, expected }) => {
        const config = app.get(ConfigService);
        const get = config.get.bind(config);
        const spy = jest
          .spyOn(config, "get")
          .mockImplementation((key, ...args) =>
            key === "ATTRIBUTION_ENABLED" ? enabled : get(key, ...args),
          );
        try {
          const res = await request(server)
            .post("/api/v1/auth/register")
            .send({
              email: "signup@example.com",
              password: "password123",
              attribution,
            })
            .expect(201);
          expect(res.text).not.toMatch(/"signup_|"attribution"/);
          const db = app.get<DataSource>(getDataSourceToken());
          const rows = await db.query(
            `SELECT signup_utm_source, signup_utm_medium, signup_utm_campaign,
                    signup_utm_content, signup_utm_term, signup_ref,
                    signup_referrer_origin, signup_landing_path
             FROM users WHERE id = $1`,
            [res.body.user.id],
          );
          expect(rows).toEqual([expected]);
          const profile = await request(server)
            .get("/api/v1/auth/profile")
            .set(authHeader(res.body.access_token))
            .expect(200);
          expect(profile.text).not.toMatch(/"signup_|"attribution"/);
        } finally {
          spy.mockRestore();
        }
      },
    );

    it("still rejects NUL outside attribution", async () => {
      await request(server)
        .post("/api/v1/auth/register")
        .send({
          email: "unsafe@example.com",
          password: "password\u0000",
          attribution: valid,
        })
        .expect(400);
    });

    it("should register a new user", async () => {
      const res = await request(server)
        .post("/api/v1/auth/register")
        .send({ email: "test@example.com", password: "password123" })
        .expect(201);

      expect(res.body).toHaveProperty("access_token");
      expect(res.body).toHaveProperty("refresh_token");
      expect(res.body).toHaveProperty("user");
      expect(res.body.user.email).toBe("test@example.com");
      expect(res.body.user).not.toHaveProperty("password");
    });

    it("should return 409 for duplicate email", async () => {
      await registerUser(server, "dup@example.com", "password123");

      await request(server)
        .post("/api/v1/auth/register")
        .send({ email: "dup@example.com", password: "password123" })
        .expect(409);
    });

    it("should return 400 for invalid email", async () => {
      await request(server)
        .post("/api/v1/auth/register")
        .send({ email: "not-an-email", password: "password123" })
        .expect(400);
    });

    it("should return 400 for short password", async () => {
      await request(server)
        .post("/api/v1/auth/register")
        .send({ email: "short@example.com", password: "12345" })
        .expect(400);
    });
  });

  describe("POST /api/v1/auth/login", () => {
    beforeEach(async () => {
      await registerUser(server, "login@example.com", "password123");
    });

    it("should login with correct credentials", async () => {
      const res = await request(server)
        .post("/api/v1/auth/login")
        .send({ email: "login@example.com", password: "password123" })
        .expect(201);

      expect(res.body).toHaveProperty("access_token");
      expect(res.body).toHaveProperty("refresh_token");
    });

    it("should return 401 for wrong password", async () => {
      await request(server)
        .post("/api/v1/auth/login")
        .send({ email: "login@example.com", password: "wrongpassword" })
        .expect(401);
    });

    it("should return 401 for non-existent user", async () => {
      await request(server)
        .post("/api/v1/auth/login")
        .send({ email: "nobody@example.com", password: "password123" })
        .expect(401);
    });
  });

  describe("GET /api/v1/auth/profile", () => {
    it("should return profile for authenticated user", async () => {
      const auth = await registerUser(
        server,
        "profile@example.com",
        "password123",
      );

      const res = await request(server)
        .get("/api/v1/auth/profile")
        .set(authHeader(auth.access_token))
        .expect(200);

      expect(res.body.email).toBe("profile@example.com");
      expect(res.body).not.toHaveProperty("password");
    });

    it("should return 401 without token", async () => {
      await request(server).get("/api/v1/auth/profile").expect(401);
    });
  });

  describe("PATCH /api/v1/auth/profile", () => {
    it("should update user profile", async () => {
      const auth = await registerUser(
        server,
        "update@example.com",
        "password123",
      );

      const res = await request(server)
        .patch("/api/v1/auth/profile")
        .set(authHeader(auth.access_token))
        .send({ email: "updated@example.com", currentPassword: "password123" })
        .expect(200);

      expect(res.body.email).toBe("updated@example.com");
    });
  });

  describe("POST /api/v1/auth/change-password", () => {
    it("should change password and allow login with new password", async () => {
      const auth = await registerUser(
        server,
        "chpwd@example.com",
        "oldpass123",
      );

      await request(server)
        .post("/api/v1/auth/change-password")
        .set(authHeader(auth.access_token))
        .send({
          currentPassword: "oldpass123",
          newPassword: "newpass123",
          confirmPassword: "newpass123",
        })
        .expect(201);

      // Login with new password should work
      await loginUser(server, "chpwd@example.com", "newpass123");
    });

    it("signs out every other session and keeps the caller's with a new pair", async () => {
      const caller = await registerUser(
        server,
        "chpwd-session@example.com",
        "oldpass123",
      );
      const otherDevice = await loginUser(
        server,
        "chpwd-session@example.com",
        "oldpass123",
      );

      const res = await request(server)
        .post("/api/v1/auth/change-password")
        .set(authHeader(caller.access_token))
        .send({
          currentPassword: "oldpass123",
          newPassword: "newpass123",
          confirmPassword: "newpass123",
        })
        .expect(201);
      expect(res.body).toEqual({
        message: "Password changed successfully",
        access_token: expect.any(String),
        refresh_token: expect.stringMatching(/^[a-f0-9]{128}$/),
        user: { id: caller.user.id, email: "chpwd-session@example.com" },
      });

      // Access tokens issued before the change are revoked, the caller's too.
      for (const stale of [caller.access_token, otherDevice.access_token]) {
        const rejected = await request(server)
          .get("/api/v1/auth/profile")
          .set(authHeader(stale))
          .expect(401);
        expect(rejected.body).toMatchObject({ errorCode: "UNAUTHORIZED" });
      }
      await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: otherDevice.refresh_token })
        .expect(401);

      // The returned pair works: access now, refresh later.
      await request(server)
        .get("/api/v1/auth/profile")
        .set(authHeader(res.body.access_token))
        .expect(200);
      const refreshed = await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: res.body.refresh_token })
        .expect(201);
      await request(server)
        .get("/api/v1/auth/profile")
        .set(authHeader(refreshed.body.access_token))
        .expect(200);
    });
  });

  describe("POST /api/v1/auth/refresh", () => {
    it("should return new tokens with valid refresh token", async () => {
      const auth = await registerUser(
        server,
        "refresh@example.com",
        "password123",
      );

      const res = await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: auth.refresh_token })
        .expect(201);

      expect(res.body).toHaveProperty("access_token");
      expect(res.body).toHaveProperty("refresh_token");
    });

    it("should return 400 for a malformed refresh token", async () => {
      await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: "invalid-token" })
        .expect(400);
    });

    it("should return 401 for an unknown well-formed refresh token", async () => {
      await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: "f".repeat(128) })
        .expect(401);
    });

    it("redeems a refresh token once; the second use gets the standard 401 body", async () => {
      const auth = await registerUser(
        server,
        "single-use@example.com",
        "password123",
      );
      await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: auth.refresh_token })
        .expect(201);

      const reused = await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: auth.refresh_token })
        .expect(401);
      expect(reused.body).toEqual({
        error: "Unauthorized access",
        errorCode: "UNAUTHORIZED",
      });
    });
  });

  describe("POST /api/v1/auth/logout", () => {
    it("should revoke refresh token on logout", async () => {
      const auth = await registerUser(
        server,
        "logout@example.com",
        "password123",
      );

      await request(server)
        .post("/api/v1/auth/logout")
        .set(authHeader(auth.access_token))
        .send({ refresh_token: auth.refresh_token })
        .expect(201);

      // Refresh with revoked token should fail
      await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: auth.refresh_token })
        .expect(401);
    });

    it("revokes every access token of the user; another device refreshes silently", async () => {
      const leaving = await registerUser(
        server,
        "logout-all@example.com",
        "password123",
      );
      const otherDevice = await loginUser(
        server,
        "logout-all@example.com",
        "password123",
      );

      await request(server)
        .post("/api/v1/auth/logout")
        .set(authHeader(leaving.access_token))
        .send({ refresh_token: leaving.refresh_token })
        .expect(201);

      for (const stale of [leaving.access_token, otherDevice.access_token]) {
        await request(server)
          .get("/api/v1/auth/profile")
          .set(authHeader(stale))
          .expect(401);
      }
      const refreshed = await request(server)
        .post("/api/v1/auth/refresh")
        .send({ refresh_token: otherDevice.refresh_token })
        .expect(201);
      await request(server)
        .get("/api/v1/auth/profile")
        .set(authHeader(refreshed.body.access_token))
        .expect(200);
    });
  });
});
