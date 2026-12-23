import { ExecutionContext, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ThrottlerModule } from "@nestjs/throttler";
import * as request from "supertest";
import { ApiErrors } from "../../../common/errors/ApiError";
import { GlobalExceptionFilter } from "../../../common/filters/GlobalExceptionFilter";
import { trustReverseProxy } from "../../../config/trusted-proxy";
import { TrialService } from "../../subscription/trial/trial.service";
import { User } from "../entities/user.entity";
import { JwtAuthGuard } from "../guards/jwt-auth.guard";
import { PASSWORD_RESET_REDIS } from "../password-reset-redis";
import { UsersService } from "../users.service";
import { WelcomeEmailService } from "../welcome-email.service";
import { GoogleAccountLinker } from "./google-account-linker";
import { GoogleAuthController } from "./google-auth.controller";
import { BINDING_COOKIE } from "./google-binding-cookie";
import {
  GOOGLE_TOKEN_ENDPOINT,
  pkceChallengeOf,
  sha256Hex,
} from "./google-oauth-client";
import { GoogleSignInEnabledGuard } from "./google-sign-in-enabled.guard";
import { GoogleSignInStore } from "./google-sign-in-store";
import { GoogleSignInService } from "./google-sign-in.service";

const ORIGIN = "https://app.example.test";
const CLIENT_ID = "client-1.apps.googleusercontent.com";
const LINKING_USER = "7b4f8c1e-3c1a-4d55-9d7e-2f0f4f7b9a11";
const ROUTES: Array<["get" | "post", string]> = [
  ["get", "/auth/google/start"],
  ["post", "/auth/google/link"],
  ["get", "/auth/google/callback"],
  ["post", "/auth/google/exchange"],
];

/** Redis with real GETDEL semantics. */
const fakeRedis = () => {
  const values = new Map<string, string>();
  return {
    values,
    set: jest.fn(
      async (key: string, value: string) => void values.set(key, value),
    ),
    getdel: jest.fn(async (key: string) => {
      const value = values.get(key) ?? null;
      values.delete(key);
      return value;
    }),
  };
};

const segment = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const idToken = (nonce: string, overrides: Record<string, unknown> = {}) =>
  `${segment({ alg: "RS256" })}.${segment({
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce,
    sub: "google-sub-1",
    email: "person@example.com",
    email_verified: true,
    ...overrides,
  })}.sig`;

const cookieOf = (response: request.Response): string | undefined =>
  ([] as string[])
    .concat(response.headers["set-cookie"] ?? [])
    .find((cookie) => cookie.startsWith(`${BINDING_COOKIE}=`));
const cookieValue = (cookie: string | undefined) =>
  cookie?.split(";")[0].split("=")[1] ?? "";
const fragmentOf = (response: request.Response) =>
  new URL(response.headers.location).hash;

// The real throttler, proxy trust, validation, exception filter, flow, store and linking rule;
// only Redis, PostgreSQL, Google's token endpoint and the session issuance are replaced.
describe("Google sign-in over HTTP", () => {
  let app: NestExpressApplication;
  const redis = fakeRedis();
  const settings: Record<string, string | undefined> = {};
  const users = {
    findOne: jest.fn(),
    create: jest.fn((data) => ({ ...data })),
    save: jest.fn((data) => Promise.resolve({ id: "new-user", ...data })),
    update: jest.fn(),
  };
  const session = {
    access_token: "jwt",
    refresh_token: "refresh",
    user: { id: "new-user", email: "person@example.com" },
  };
  const usersService = {
    issueSession: jest.fn(),
    signupAttributionColumns: jest.fn(() => ({})),
    verifyCurrentPassword: jest.fn(),
  };
  const welcomeEmails = { sendDetached: jest.fn() };
  const trials = { grantAtRegistration: jest.fn() };
  let fetchSpy: jest.SpyInstance;
  let nextClient = 1;
  const newClient = () => `198.51.100.${nextClient++}`;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 30 }])],
      controllers: [GoogleAuthController],
      providers: [
        GoogleSignInEnabledGuard,
        GoogleSignInService,
        GoogleSignInStore,
        GoogleAccountLinker,
        { provide: PASSWORD_RESET_REDIS, useValue: redis },
        { provide: getRepositoryToken(User), useValue: users },
        { provide: UsersService, useValue: usersService },
        { provide: WelcomeEmailService, useValue: welcomeEmails },
        { provide: TrialService, useValue: trials },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => settings[key] },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          if (req.headers.authorization !== "Bearer valid") return false;
          req.user = { id: LINKING_USER };
          return true;
        },
      })
      .compile();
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
    Object.assign(settings, {
      FRONTEND_URL: ORIGIN,
      GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET: "client-secret",
    });
    redis.values.clear();
    redis.set.mockClear();
    redis.getdel.mockClear();
    users.findOne.mockReset().mockResolvedValue(null);
    users.save.mockClear();
    users.update.mockReset();
    usersService.issueSession.mockReset().mockResolvedValue(session);
    usersService.verifyCurrentPassword.mockReset().mockResolvedValue(undefined);
    welcomeEmails.sendDetached.mockClear();
    trials.grantAtRegistration.mockClear();
    fetchSpy = jest.spyOn(global, "fetch");
  });

  afterEach(() => fetchSpy.mockRestore());

  const http = () => request(app.getHttpServer());

  const start = async (client = newClient(), query = "") => {
    const response = await http()
      .get(`/auth/google/start${query}`)
      .set("X-Forwarded-For", client);
    // A refused start (404, 429) has no Location; about:blank keeps the helper total.
    const location = new URL(response.headers.location ?? "about:blank");
    return { response, location, binding: cookieValue(cookieOf(response)) };
  };

  /** The stored state record of a started flow (read without consuming it). */
  const storedState = (state: string) =>
    JSON.parse(redis.values.get(`gsignin:s:${sha256Hex(state)}`) ?? "null");

  const googleAnswers = (body: unknown, status = 200) =>
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      }),
    );

  const callback = (query: string, binding?: string, client = newClient()) => {
    const call = http()
      .get(`/auth/google/callback${query}`)
      .set("X-Forwarded-For", client);
    return binding ? call.set("Cookie", `${BINDING_COOKIE}=${binding}`) : call;
  };

  /** start → Google consents → callback: the one-time code and the rotated binding. */
  const reachDonePage = async (
    tokenOverrides: Record<string, unknown> = {},
  ) => {
    const { location, binding } = await start();
    const state = location.searchParams.get("state") ?? "";
    googleAnswers({
      id_token: idToken(storedState(state).nonce, tokenOverrides),
    });
    const response = await callback(
      `?state=${state}&code=4/google-code`,
      binding,
    );
    const code =
      new URLSearchParams(fragmentOf(response).slice(1)).get("code") ?? "";
    return { response, code, binding: cookieValue(cookieOf(response)) };
  };

  const exchange = (body: object, binding?: string, client = newClient()) => {
    const call = http()
      .post("/auth/google/exchange")
      .set("X-Forwarded-For", client)
      .send(body);
    return binding ? call.set("Cookie", `${BINDING_COOKIE}=${binding}`) : call;
  };

  describe("while dormant", () => {
    it.each([
      ["no client id", { GOOGLE_OAUTH_CLIENT_ID: undefined }],
      ["no secret", { GOOGLE_OAUTH_CLIENT_SECRET: "" }],
    ])(
      "answers every route like an unknown one with %s",
      async (_label, override) => {
        Object.assign(settings, override);
        const unknown = await http().get("/auth/google/nowhere");

        for (const [method, path] of ROUTES) {
          const response = await http()
            [method](path)
            .set("X-Forwarded-For", newClient());
          expect({
            path,
            status: response.status,
            body: response.body,
          }).toEqual({
            path,
            status: 404,
            body: {
              ...unknown.body,
              error: `Cannot ${method.toUpperCase()} ${path}`,
            },
          });
          expect(cookieOf(response)).toBeUndefined();
        }
        expect(unknown.status).toBe(404);
        expect(redis.set).not.toHaveBeenCalled();
      },
    );

    it("does not spend the client's throttle budget", async () => {
      settings.GOOGLE_OAUTH_CLIENT_SECRET = undefined;
      const client = newClient();
      for (let i = 0; i < 25; i++) {
        expect((await start(client)).response.status).toBe(404);
      }
      settings.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret";

      expect((await start(client)).response.status).toBe(302);
    });
  });

  describe("GET /auth/google/start", () => {
    it("redirects to Google with PKCE S256, a nonce, prompt=select_account and the fixed callback", async () => {
      const { response, location } = await start();

      expect(response.status).toBe(302);
      expect(location.origin + location.pathname).toBe(
        "https://accounts.google.com/o/oauth2/v2/auth",
      );
      const params = Object.fromEntries(location.searchParams);
      const record = storedState(params.state);
      expect(params).toEqual({
        client_id: CLIENT_ID,
        redirect_uri: `${ORIGIN}/api/v1/auth/google/callback`,
        response_type: "code",
        scope: "openid email",
        state: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        nonce: record.nonce,
        code_challenge: pkceChallengeOf(record.codeVerifier),
        code_challenge_method: "S256",
        prompt: "select_account",
      });
      expect(record).toMatchObject({ intent: "login", userId: null });
      expect(redis.set).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        "EX",
        600,
      );
    });

    it("sets an HttpOnly, Secure, SameSite=Lax binding cookie scoped to the Google routes", async () => {
      const { response, location, binding } = await start();

      const cookie = cookieOf(response) ?? "";
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; Secure/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(cookie).toMatch(/; Path=\/api\/v1\/auth\/google/);
      expect(cookie).toMatch(/; Max-Age=600/);
      expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(
        storedState(location.searchParams.get("state") ?? "").bindingHash,
      ).toBe(sha256Hex(binding));
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it.each([
      ["?locale=uk-UA", "uk"],
      ["?locale=de", null],
      [`?locale=${"uk".repeat(5)}`, null],
      ["", null],
    ])("stores the locale of %s as %p", async (query, locale) => {
      const { location } = await start(newClient(), query);

      expect(storedState(location.searchParams.get("state") ?? "").locale).toBe(
        locale,
      );
    });

    it("sends the browser to the done page with google_failed when Redis is down", async () => {
      redis.set.mockRejectedValueOnce(new Error("offline"));

      const { response } = await start();

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(
        `${ORIGIN}/auth/google/done#error=google_failed`,
      );
      expect(cookieOf(response)).toBeUndefined();
    });

    it("answers a client's 21st start within a minute with 429", async () => {
      const client = newClient();
      for (let i = 0; i < 20; i++) {
        expect((await start(client)).response.status).toBe(302);
      }

      const { response } = await start(client);

      expect(response.status).toBe(429);
      expect(response.body.errorCode).toBe("RATE_LIMITED");
    });
  });

  describe("GET /auth/google/callback", () => {
    it("refuses a callback without the binding cookie and consumes the state", async () => {
      const { location, binding } = await start();
      const state = location.searchParams.get("state");

      const refused = await callback(`?state=${state}&code=4/x`);
      const retried = await callback(`?state=${state}&code=4/x`, binding);

      expect(refused.status).toBe(302);
      expect(refused.headers.location).toBe(
        `${ORIGIN}/auth/google/done#error=invalid_state`,
      );
      expect(cookieOf(refused)).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(fragmentOf(retried)).toBe("#error=invalid_state");
      expect(redis.values.size).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("refuses another browser's binding cookie", async () => {
      const { location } = await start();
      const { binding: otherBrowser } = await start();

      const response = await callback(
        `?state=${location.searchParams.get("state")}&code=4/x`,
        otherBrowser,
      );

      expect(fragmentOf(response)).toBe("#error=invalid_state");
    });

    it("refuses an over-long or malformed state without touching Redis", async () => {
      for (const state of ["s".repeat(129), "short", ""]) {
        const response = await callback(
          `?state=${state}&code=4/x`,
          "b".repeat(43),
        );
        expect(fragmentOf(response)).toBe("#error=invalid_state");
      }
      expect(redis.getdel).not.toHaveBeenCalled();
    });

    it.each([
      ["access_denied", "#error=access_denied"],
      ["server_error<script>", "#error=google_failed"],
    ])(
      "passes Google's error %s on only as a fixed code",
      async (error, fragment) => {
        const { location, binding } = await start();

        const response = await callback(
          `?state=${location.searchParams.get("state")}&error=${encodeURIComponent(error)}`,
          binding,
        );

        expect(fragmentOf(response)).toBe(fragment);
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it("redeems Google's code at the fixed token endpoint and hands out a one-time code", async () => {
      const { response, code, binding } = await reachDonePage();

      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(
        `${ORIGIN}/auth/google/done#code=${code}`,
      );
      expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(binding).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe(GOOGLE_TOKEN_ENDPOINT);
      expect(init).toMatchObject({ method: "POST", redirect: "error" });
      const form = new URLSearchParams(init.body);
      expect(form.get("code")).toBe("4/google-code");
      expect(form.get("grant_type")).toBe("authorization_code");
      expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(form.get("redirect_uri")).toBe(
        `${ORIGIN}/api/v1/auth/google/callback`,
      );
    });

    it.each([
      [
        "Google refuses the code",
        () => googleAnswers({ error: "invalid_grant" }, 400),
      ],
      [
        "the nonce differs",
        () => googleAnswers({ id_token: idToken("other-nonce") }),
      ],
      [
        "Google is unreachable",
        () => fetchSpy.mockRejectedValueOnce(new TypeError("fetch failed")),
      ],
    ])("sends google_failed when %s", async (_label, arrange) => {
      const { location, binding } = await start();
      arrange();

      const response = await callback(
        `?state=${location.searchParams.get("state")}&code=4/x`,
        binding,
      );

      expect(fragmentOf(response)).toBe("#error=google_failed");
      expect(redis.values.size).toBe(0);
    });
  });

  describe("POST /auth/google/exchange", () => {
    it("creates the account, welcomes it like a sign-up and answers like login", async () => {
      const { code, binding } = await reachDonePage();
      const client = newClient();

      const response = await exchange({ code, locale: "ru" }, binding, client);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(session);
      expect(cookieOf(response)).toMatch(/Expires=Thu, 01 Jan 1970/);
      expect(users.save).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "person@example.com",
          google_sub: "google-sub-1",
          password_set: false,
          email_locale: "ru",
        }),
      );
      expect(welcomeEmails.sendDetached).toHaveBeenCalledWith(
        session.user,
        "ru",
      );
      expect(trials.grantAtRegistration).toHaveBeenCalledWith(
        "new-user",
        client,
      );
    });

    it("signs in a linked account without welcoming it again", async () => {
      const { code, binding } = await reachDonePage();
      users.findOne.mockResolvedValueOnce({
        id: "user-1",
        email: "person@example.com",
        isActive: true,
        token_version: 2,
      });

      const response = await exchange({ code }, binding);

      expect(response.status).toBe(200);
      expect(usersService.issueSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: "user-1" }),
        2,
      );
      expect(welcomeEmails.sendDetached).not.toHaveBeenCalled();
      expect(trials.grantAtRegistration).not.toHaveBeenCalled();
    });

    it("refuses a code without the binding cookie and spends it", async () => {
      const { code, binding } = await reachDonePage();

      const refused = await exchange({ code });
      const retried = await exchange({ code }, binding);

      expect(refused.status).toBe(400);
      expect(refused.body).toEqual({
        error: "Google sign-in failed or has expired. Try again.",
        errorCode: "GOOGLE_SIGN_IN_FAILED",
      });
      expect(retried.status).toBe(400);
      expect(users.save).not.toHaveBeenCalled();
    });

    it("refuses the binding value the callback already spent", async () => {
      const { location, binding: startBinding } = await start();
      const state = location.searchParams.get("state");
      googleAnswers({ id_token: idToken(storedState(state ?? "").nonce) });
      const done = await callback(`?state=${state}&code=4/x`, startBinding);
      const code = new URLSearchParams(fragmentOf(done).slice(1)).get("code");

      const response = await exchange({ code }, startBinding);

      expect(response.body.errorCode).toBe("GOOGLE_SIGN_IN_FAILED");
    });

    it("answers 409 GOOGLE_ACCOUNT_EXISTS for a password account with the email, spending the code", async () => {
      const { code, binding } = await reachDonePage();
      users.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "user-1" });

      const response = await exchange({ code }, binding);
      const retried = await exchange({ code }, binding);

      expect(response.status).toBe(409);
      expect(response.body.errorCode).toBe("GOOGLE_ACCOUNT_EXISTS");
      expect(response.body.email).toBe("person@example.com");
      expect(retried.body.errorCode).toBe("GOOGLE_SIGN_IN_FAILED");
      expect(users.save).not.toHaveBeenCalled();
      expect(users.update).not.toHaveBeenCalled();
    });

    it("answers GOOGLE_EMAIL_UNVERIFIED for an unverified new email", async () => {
      const { code, binding } = await reachDonePage({ email_verified: false });

      const response = await exchange({ code }, binding);

      expect(response.status).toBe(400);
      expect(response.body.errorCode).toBe("GOOGLE_EMAIL_UNVERIFIED");
    });

    it.each([
      ["an over-long code", { code: "c".repeat(129) }],
      ["a missing code", {}],
      ["an over-long locale", { code: "c".repeat(43), locale: "uk-UA-xyz" }],
    ])("answers 400 for %s before touching Redis", async (_label, body) => {
      const response = await exchange(body, "b".repeat(43));

      expect(response.status).toBe(400);
      expect(redis.getdel).not.toHaveBeenCalled();
    });

    it("refuses a form post with 415", async () => {
      const response = await http()
        .post("/auth/google/exchange")
        .set("X-Forwarded-For", newClient())
        .type("form")
        .send({ code: "c".repeat(43) });

      expect(response.status).toBe(415);
    });

    it("answers 503 GOOGLE_SIGN_IN_UNAVAILABLE when Redis is down", async () => {
      redis.getdel.mockRejectedValueOnce(new Error("offline"));

      const response = await exchange({ code: "c".repeat(43) }, "b".repeat(43));

      expect(response.status).toBe(503);
      expect(response.body.errorCode).toBe("GOOGLE_SIGN_IN_UNAVAILABLE");
    });

    it("answers a client's 11th exchange within a minute with 429", async () => {
      const client = newClient();
      for (let i = 0; i < 10; i++) {
        expect(
          (await exchange({ code: "c".repeat(43) }, undefined, client)).status,
        ).toBe(400);
      }

      const response = await exchange(
        { code: "c".repeat(43) },
        undefined,
        client,
      );

      expect(response.status).toBe(429);
    });
  });

  describe("POST /auth/google/link", () => {
    const link = (body: object, client = newClient()) =>
      http()
        .post("/auth/google/link")
        .set("X-Forwarded-For", client)
        .set("Authorization", "Bearer valid")
        .send(body);

    it("checks the password, then returns the Google URL and sets the binding cookie", async () => {
      const response = await link({ currentPassword: "right-pw" });

      expect(response.status).toBe(200);
      expect(usersService.verifyCurrentPassword).toHaveBeenCalledWith(
        LINKING_USER,
        "right-pw",
      );
      const url = new URL(response.body.url);
      expect(url.searchParams.get("prompt")).toBe("select_account");
      const record = storedState(url.searchParams.get("state") ?? "");
      expect(record).toMatchObject({
        intent: "link",
        userId: LINKING_USER,
        locale: null,
      });
      expect(record.bindingHash).toBe(
        sha256Hex(cookieValue(cookieOf(response))),
      );
    });

    it("finishes by linking the Google account to the signed-in user", async () => {
      const started = await link({ currentPassword: "right-pw" });
      const state = new URL(started.body.url).searchParams.get("state") ?? "";
      googleAnswers({ id_token: idToken(storedState(state).nonce) });
      const done = await callback(
        `?state=${state}&code=4/x`,
        cookieValue(cookieOf(started)),
      );
      const code = new URLSearchParams(fragmentOf(done).slice(1)).get("code");
      users.findOne
        .mockResolvedValueOnce({
          id: LINKING_USER,
          email: "Person@example.com",
          isActive: true,
          token_version: 1,
          google_sub: null,
        })
        .mockResolvedValueOnce(null);
      users.update.mockResolvedValueOnce({ affected: 1 });

      const response = await exchange({ code }, cookieValue(cookieOf(done)));

      expect(response.status).toBe(200);
      expect(users.update).toHaveBeenCalledWith(
        expect.objectContaining({ id: LINKING_USER }),
        { google_sub: "google-sub-1" },
      );
      expect(welcomeEmails.sendDetached).not.toHaveBeenCalled();
    });

    it("refuses a wrong password and stores nothing", async () => {
      usersService.verifyCurrentPassword.mockRejectedValueOnce(
        ApiErrors.VALIDATION_ERROR(
          "currentPassword",
          "Current password is incorrect",
        ),
      );

      const response = await link({ currentPassword: "wrong" });

      expect(response.status).toBe(400);
      expect(redis.set).not.toHaveBeenCalled();
      expect(cookieOf(response)).toBeUndefined();
    });

    it("requires a signed-in user and a JSON body", async () => {
      const anonymous = await http()
        .post("/auth/google/link")
        .set("X-Forwarded-For", newClient())
        .send({ currentPassword: "x" });
      const missing = await link({});

      expect(anonymous.status).toBe(403);
      expect(missing.status).toBe(400);
      expect(usersService.verifyCurrentPassword).not.toHaveBeenCalled();
    });

    it("answers a client's 6th link start within a minute with 429", async () => {
      const client = newClient();
      for (let i = 0; i < 5; i++) {
        expect((await link({ currentPassword: "pw" }, client)).status).toBe(
          200,
        );
      }

      expect((await link({ currentPassword: "pw" }, client)).status).toBe(429);
    });
  });
});
