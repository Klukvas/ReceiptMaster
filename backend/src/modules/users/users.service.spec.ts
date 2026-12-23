import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { JwtService } from "@nestjs/jwt";
import { ConfigService } from "@nestjs/config";
import * as bcrypt from "bcrypt";
import { UsersService } from "./users.service";
import { User } from "./entities/user.entity";
import { RefreshToken } from "./entities/refresh-token.entity";
import { ApiErrorResponse } from "../../common/errors/ApiError";
import { QueryFailedError } from "typeorm";
import { hashRefreshToken } from "./refresh-tokens";

jest.mock("bcrypt");

/** A mocked TypeORM UpdateQueryBuilder chain answering `execute` with `result`. */
const updateBuilder = (result: unknown) => ({
  update: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  andWhere: jest.fn().mockReturnThis(),
  returning: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue(result),
});

/** The bump is `token_version + 1` evaluated by PostgreSQL, never read-modify-write. */
const expectAtomicBump = (bump: ReturnType<typeof updateBuilder>) => {
  const [[values]] = bump.set.mock.calls;
  expect(values.token_version()).toBe(`"token_version" + 1`);
  expect(bump.returning).toHaveBeenCalledWith(["token_version"]);
};

// Token persistence and rotation run against PostgreSQL in
// test/refresh-rotation.e2e-spec.ts and test/refresh-token-security.e2e-spec.ts;
// these mocks only cover the service's own validation and wiring.
describe("UsersService", () => {
  let service: UsersService;
  const getConfig = jest.fn();
  let userRepo: any;
  let refreshTokenRepo: any;
  let tokenStore: any;
  let txTokenRepo: any;
  let txManager: any;
  let jwtService: jest.Mocked<JwtService>;

  const mockUser: Partial<User> = {
    id: "user-1",
    email: "test@test.com",
    password: "hashed-password",
    isActive: true,
  };

  beforeEach(async () => {
    getConfig.mockReset();
    txTokenRepo = { update: jest.fn(), insert: jest.fn() };
    txManager = {
      update: jest.fn(),
      getRepository: jest.fn().mockReturnValue(txTokenRepo),
      createQueryBuilder: jest.fn(),
    };
    userRepo = {
      findOne: jest.fn(),
      create: jest.fn((data) => ({ ...data })),
      save: jest.fn((data) => Promise.resolve({ id: "user-1", ...data })),
      update: jest.fn(),
      manager: { transaction: jest.fn((work) => work(txManager)) },
    };
    tokenStore = { insert: jest.fn() };
    refreshTokenRepo = {
      update: jest.fn(),
      manager: {
        transaction: jest.fn(),
        getRepository: jest.fn().mockReturnValue(tokenStore),
        createQueryBuilder: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: userRepo },
        {
          provide: getRepositoryToken(RefreshToken),
          useValue: refreshTokenRepo,
        },
        {
          provide: JwtService,
          useValue: { sign: jest.fn().mockReturnValue("jwt-token") },
        },
        {
          provide: ConfigService,
          useValue: { get: getConfig },
        },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
    jwtService = module.get(JwtService);
  });

  describe("register", () => {
    it("should register a new user and return tokens", async () => {
      userRepo.findOne.mockResolvedValue(null);
      (bcrypt.hash as jest.Mock).mockResolvedValue("hashed-pw");

      const result = await service.register({
        email: "new@test.com",
        password: "Password123!",
      });

      expect(result.access_token).toBe("jwt-token");
      expect(jwtService.sign).toHaveBeenCalledWith({
        sub: "user-1",
        email: "new@test.com",
        tv: 0,
      });
      expect(result.refresh_token).toMatch(/^[a-f0-9]{128}$/);
      expect(result.user.email).toBe("new@test.com");
      expect(userRepo.create).toHaveBeenCalled();
      expect(userRepo.save.mock.calls[0][0]).toStrictEqual({
        email: "new@test.com",
        password: "hashed-pw",
        email_locale: null,
      });
      expect(tokenStore.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          token_hash: hashRefreshToken(result.refresh_token),
          family_id: expect.any(String),
        }),
      );
      expect(tokenStore.insert.mock.calls[0][0]).not.toHaveProperty("token");
    });

    const credentials = { email: "new@example.com", password: "password123" };

    it.each([true, "true"])("saves attribution for %p", async (flag) => {
      getConfig.mockReturnValue(flag);
      const result = await service.register({
        ...credentials,
        attribution: {
          utmSource: "pdf",
          utmMedium: "link",
          utmCampaign: "launch",
          utmContent: "footer",
          utmTerm: "tools",
          ref: "partner",
          referrerOrigin: "https://example.com",
          landingPath: "/tools",
        },
      });
      expect(getConfig).toHaveBeenCalledWith("ATTRIBUTION_ENABLED");
      expect(userRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          signup_utm_source: "pdf",
          signup_utm_medium: "link",
          signup_utm_campaign: "launch",
          signup_utm_content: "footer",
          signup_utm_term: "tools",
          signup_ref: "partner",
          signup_referrer_origin: "https://example.com",
          signup_landing_path: "/tools",
        }),
      );
      expect(result.user).toEqual({ id: "user-1", email: credentials.email });
    });

    it.each([false, "false", undefined, "1"])(
      "ignores attribution with flag %p",
      async (flag) => {
        getConfig.mockReturnValue(flag);
        (bcrypt.hash as jest.Mock).mockResolvedValue("hashed-pw");
        await service.register({ ...credentials, attribution: { ref: "pdf" } });
        expect(userRepo.save.mock.calls[0][0]).toStrictEqual({
          email: credentials.email,
          password: "hashed-pw",
          email_locale: null,
        });
      },
    );

    it("drops invalid fields even for direct service calls", async () => {
      getConfig.mockReturnValue(true);
      await service.register({
        ...credentials,
        attribution: { utmSource: "pdf", ref: "x".repeat(129) },
      });
      const saved = userRepo.save.mock.calls[0][0];
      expect(saved.signup_utm_source).toBe("pdf");
      expect(saved.signup_ref).toBeUndefined();
    });

    it("should throw if user already exists", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);

      await expect(
        service.register({ email: "test@test.com", password: "pw" }),
      ).rejects.toThrow(ApiErrorResponse);
    });
  });

  describe("register unique-violation race", () => {
    const emailViolation = () =>
      new QueryFailedError(
        'INSERT INTO "users"',
        [],
        Object.assign(new Error("duplicate key"), {
          code: "23505",
          detail: "Key (email)=(new@test.com) already exists.",
        }),
      );

    it("answers 409 USER_ALREADY_EXISTS when the email index rejects the insert", async () => {
      userRepo.findOne.mockResolvedValue(null);
      (bcrypt.hash as jest.Mock).mockResolvedValue("hashed-pw");
      userRepo.save.mockRejectedValue(emailViolation());

      await expect(
        service.register({ email: "new@test.com", password: "Password123!" }),
      ).rejects.toMatchObject({
        statusCode: 409,
        errorCode: "USER_ALREADY_EXISTS",
      });
      expect(tokenStore.insert).not.toHaveBeenCalled();
    });

    it("lets other save failures through", async () => {
      userRepo.findOne.mockResolvedValue(null);
      (bcrypt.hash as jest.Mock).mockResolvedValue("hashed-pw");
      const failure = new Error("connection lost");
      userRepo.save.mockRejectedValue(failure);

      await expect(
        service.register({ email: "new@test.com", password: "Password123!" }),
      ).rejects.toBe(failure);
    });
  });

  describe("login", () => {
    it("should login and return tokens", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      const result = await service.login({
        email: "test@test.com",
        password: "correct-pw",
      });

      expect(result.access_token).toBe("jwt-token");
      expect(result.user.id).toBe("user-1");
    });

    it("signs the access token with the account's current token version", async () => {
      userRepo.findOne.mockResolvedValue({ ...mockUser, token_version: 7 });
      (bcrypt.compare as jest.Mock).mockResolvedValue(true);

      await service.login({ email: "test@test.com", password: "correct-pw" });

      // token_version is not selected by default; login must ask for it.
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ token_version: true }),
        }),
      );
      expect(jwtService.sign).toHaveBeenCalledWith({
        sub: "user-1",
        email: "test@test.com",
        tv: 7,
      });
    });

    it("should throw if user not found", async () => {
      userRepo.findOne.mockResolvedValue(null);

      await expect(
        service.login({ email: "unknown@test.com", password: "pw" }),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if user is not active", async () => {
      userRepo.findOne.mockResolvedValue({ ...mockUser, isActive: false });

      await expect(
        service.login({ email: "test@test.com", password: "pw" }),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if password is invalid", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.login({ email: "test@test.com", password: "wrong" }),
      ).rejects.toThrow(ApiErrorResponse);
    });
  });

  describe("refreshToken", () => {
    it.each([undefined, null, "", 1, {}, [], "x".repeat(128), "a".repeat(127)])(
      "rejects malformed token %p before querying",
      async (malformed) => {
        await expect(service.refreshToken(malformed as string)).rejects.toThrow(
          ApiErrorResponse,
        );
        expect(refreshTokenRepo.manager.transaction).not.toHaveBeenCalled();
      },
    );
  });

  describe("revokeRefreshToken", () => {
    it("rejects a malformed token before querying", async () => {
      await expect(
        service.revokeRefreshToken("x".repeat(128), "user-1"),
      ).rejects.toThrow(ApiErrorResponse);
      expect(
        refreshTokenRepo.manager.createQueryBuilder,
      ).not.toHaveBeenCalled();
    });

    const logoutManager = () => {
      const bump = updateBuilder({ raw: [{ token_version: 4 }] });
      const revoke = updateBuilder({ affected: 0, raw: [] });
      const manager = {
        createQueryBuilder: jest
          .fn()
          .mockReturnValueOnce(bump)
          .mockReturnValueOnce(revoke),
      };
      refreshTokenRepo.manager.transaction.mockImplementation((work) =>
        work(manager),
      );
      return { bump, revoke, manager };
    };

    it("revokes only a token of the signed-in user, so a foreign one is a no-op", async () => {
      const { revoke } = logoutManager();

      await expect(
        service.revokeRefreshToken("a".repeat(128), "user-1"),
      ).resolves.toBeUndefined();

      expect(revoke.set).toHaveBeenCalledWith({ revoked: true });
      expect(revoke.andWhere).toHaveBeenCalledWith("user_id = :userId", {
        userId: "user-1",
      });
    });

    it("bumps the user's token version in SQL, before revoking (users row first)", async () => {
      const { bump, revoke } = logoutManager();

      await service.revokeRefreshToken("a".repeat(128), "user-1");

      expect(refreshTokenRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(bump.update).toHaveBeenCalledWith(User);
      expectAtomicBump(bump);
      expect(bump.where).toHaveBeenCalledWith("id = :id", { id: "user-1" });
      expect(bump.execute.mock.invocationCallOrder[0]).toBeLessThan(
        revoke.execute.mock.invocationCallOrder[0],
      );
    });
  });

  describe("revokeAllUserTokens", () => {
    it("revokes every live token of the user", async () => {
      await service.revokeAllUserTokens("user-1");

      expect(refreshTokenRepo.update).toHaveBeenCalledWith(
        { user_id: "user-1", revoked: false },
        { revoked: true },
      );
    });
  });

  describe("findById", () => {
    it("should return user by id", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);

      const result = await service.findById("user-1");

      expect(result).toEqual(mockUser);
    });

    it("should return null if not found", async () => {
      userRepo.findOne.mockResolvedValue(null);

      const result = await service.findById("unknown");

      expect(result).toBeNull();
    });
  });

  describe("findByEmail", () => {
    it("should return user by email", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);

      const result = await service.findByEmail("test@test.com");

      expect(result).toEqual(mockUser);
    });
  });

  describe("updateProfile", () => {
    it("changes the email when the current password is right", async () => {
      userRepo.findOne
        .mockResolvedValueOnce({ ...mockUser }) // the account itself
        .mockResolvedValueOnce(null) // nobody else uses the new email
        .mockResolvedValueOnce({ ...mockUser, email: "new@test.com" });
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      const result = await service.updateProfile("user-1", {
        email: "new@test.com",
        currentPassword: "right-pw",
      });

      expect(bcrypt.compare).toHaveBeenCalledWith(
        "right-pw",
        "hashed-password",
      );
      expect(userRepo.update).toHaveBeenCalledWith("user-1", {
        email: "new@test.com",
      });
      expect(result.email).toBe("new@test.com");
      expect(result).not.toHaveProperty("password");
    });

    it("refuses an email change without the current password (400 VALIDATION_ERROR)", async () => {
      userRepo.findOne.mockResolvedValueOnce({ ...mockUser });

      const refusal = service.updateProfile("user-1", {
        email: "new@test.com",
      });

      await expect(refusal).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "VALIDATION_ERROR",
        error:
          "Validation error for currentPassword: Current password is required to change the email",
      });
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it("refuses a wrong current password with exactly the change-password error", async () => {
      userRepo.findOne.mockResolvedValueOnce({ ...mockUser });
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

      const refusal = service.updateProfile("user-1", {
        email: "new@test.com",
        currentPassword: "wrong-pw",
      });

      await expect(refusal).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "VALIDATION_ERROR",
        error:
          "Validation error for currentPassword: Current password is incorrect",
      });
      expect(userRepo.update).not.toHaveBeenCalled();
      // Checked before the duplicate lookup, so taken addresses cannot be probed without it.
      expect(userRepo.findOne).toHaveBeenCalledTimes(1);
    });

    it("should throw if email is taken by another user", async () => {
      userRepo.findOne
        .mockResolvedValueOnce({ ...mockUser })
        .mockResolvedValueOnce({ id: "other-user", email: "taken@test.com" });
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      await expect(
        service.updateProfile("user-1", {
          email: "taken@test.com",
          currentPassword: "right-pw",
        }),
      ).rejects.toMatchObject({ errorCode: "USER_ALREADY_EXISTS" });
    });

    it("keeps the same email (any casing) without asking for the password", async () => {
      (bcrypt.compare as jest.Mock).mockClear();
      userRepo.findOne
        .mockResolvedValueOnce({ ...mockUser, email: "Test@Test.com" }) // legacy capitals
        .mockResolvedValueOnce({ ...mockUser }) // same user owns the email
        .mockResolvedValueOnce({ ...mockUser });

      const result = await service.updateProfile("user-1", {
        email: "test@test.com",
      });

      expect(result).toBeDefined();
      expect(bcrypt.compare).not.toHaveBeenCalled();
    });

    it("answers 404 for an account that no longer exists", async () => {
      userRepo.findOne.mockResolvedValueOnce(null);

      await expect(
        service.updateProfile("user-1", { email: "new@test.com" }),
      ).rejects.toMatchObject({ errorCode: "USER_NOT_FOUND" });
    });
  });

  describe("changePassword", () => {
    const changeValidPassword = () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock)
        .mockResolvedValueOnce(true) // current password is valid
        .mockResolvedValueOnce(false); // new password is different
      (bcrypt.hash as jest.Mock).mockResolvedValue("new-hashed-pw");
      const bump = updateBuilder({ raw: [{ token_version: 3 }] });
      txManager.createQueryBuilder.mockReturnValue(bump);
      return bump;
    };

    const validChange = {
      currentPassword: "old-pw",
      newPassword: "new-pw",
      confirmPassword: "new-pw",
    };

    it("should change password successfully", async () => {
      changeValidPassword();

      await service.changePassword("user-1", validChange);

      expect(userRepo.manager.transaction).toHaveBeenCalledTimes(1);
      expect(txManager.update).toHaveBeenCalledWith(User, "user-1", {
        password: "new-hashed-pw",
      });
      expect(txManager.getRepository).toHaveBeenCalledWith(RefreshToken);
      expect(txTokenRepo.update).toHaveBeenCalledWith(
        { user_id: "user-1", revoked: false },
        { revoked: true },
      );
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it("bumps the token version atomically in the same transaction", async () => {
      const bump = changeValidPassword();

      await service.changePassword("user-1", validChange);

      expect(bump.update).toHaveBeenCalledWith(User);
      expectAtomicBump(bump);
      expect(bump.where).toHaveBeenCalledWith("id = :id", { id: "user-1" });
    });

    it("returns a new pair for the calling session, signed with the bumped version", async () => {
      changeValidPassword();

      const result = await service.changePassword("user-1", validChange);

      expect(result).toEqual({
        access_token: "jwt-token",
        refresh_token: expect.stringMatching(/^[a-f0-9]{128}$/),
        user: { id: "user-1", email: "test@test.com" },
      });
      expect(jwtService.sign).toHaveBeenCalledWith({
        sub: "user-1",
        email: "test@test.com",
        tv: 3,
      });
      // The new refresh token is stored after the revocation, so it survives it.
      expect(txTokenRepo.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          token_hash: hashRefreshToken(result.refresh_token),
        }),
      );
      expect(txTokenRepo.update.mock.invocationCallOrder[0]).toBeLessThan(
        txTokenRepo.insert.mock.invocationCallOrder[0],
      );
    });

    it("should throw if passwords do not match", async () => {
      await expect(
        service.changePassword("user-1", {
          currentPassword: "old",
          newPassword: "new1",
          confirmPassword: "new2",
        }),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if user not found", async () => {
      userRepo.findOne.mockResolvedValue(null);

      await expect(
        service.changePassword("user-1", {
          currentPassword: "old",
          newPassword: "new",
          confirmPassword: "new",
        }),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if current password is wrong", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

      await expect(
        service.changePassword("user-1", {
          currentPassword: "wrong",
          newPassword: "new",
          confirmPassword: "new",
        }),
      ).rejects.toThrow(ApiErrorResponse);
    });

    it("should throw if new password same as old", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock)
        .mockResolvedValueOnce(true) // current password valid
        .mockResolvedValueOnce(true); // new password same as old

      await expect(
        service.changePassword("user-1", {
          currentPassword: "same",
          newPassword: "same",
          confirmPassword: "same",
        }),
      ).rejects.toThrow(ApiErrorResponse);
    });
  });

  describe("accounts without a password of their own (created through Google)", () => {
    const googleOnly = { ...mockUser, password_set: false };

    it("answers PASSWORD_NOT_SET to a password change, before comparing anything", async () => {
      userRepo.findOne.mockResolvedValue(googleOnly);
      (bcrypt.compare as jest.Mock).mockClear();

      await expect(
        service.changePassword("user-1", {
          currentPassword: "anything",
          newPassword: "new-password-1",
          confirmPassword: "new-password-1",
        }),
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "PASSWORD_NOT_SET",
      });

      expect(bcrypt.compare).not.toHaveBeenCalled();
      expect(userRepo.manager.transaction).not.toHaveBeenCalled();
      // password_set is not selected by default; the check must ask for it.
      expect(userRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            password_set: true,
            password: true,
          }),
        }),
      );
    });

    it("answers PASSWORD_NOT_SET to an email change, with or without a password", async () => {
      for (const currentPassword of [undefined, "anything"]) {
        userRepo.findOne.mockResolvedValueOnce(googleOnly);

        await expect(
          service.updateProfile("user-1", {
            email: "new@test.com",
            currentPassword,
          }),
        ).rejects.toMatchObject({ errorCode: "PASSWORD_NOT_SET" });
      }
      expect(userRepo.update).not.toHaveBeenCalled();
    });

    it("still lets the profile be saved with the same email", async () => {
      userRepo.findOne
        .mockResolvedValueOnce(googleOnly)
        .mockResolvedValueOnce({ ...mockUser })
        .mockResolvedValueOnce({ ...mockUser });

      await expect(
        service.updateProfile("user-1", { email: "test@test.com" }),
      ).resolves.toBeDefined();
    });

    it("refuses a password sign-in: the random hash never matches", async () => {
      userRepo.findOne.mockResolvedValue({ ...googleOnly, token_version: 0 });
      (bcrypt.compare as jest.Mock).mockResolvedValue(false);

      await expect(
        service.login({ email: "test@test.com", password: "guess" }),
      ).rejects.toMatchObject({ errorCode: "INVALID_CREDENTIALS" });
    });
  });

  describe("verifyCurrentPassword (connecting Google)", () => {
    it("passes with the right password", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(true);

      await expect(
        service.verifyCurrentPassword("user-1", "right-pw"),
      ).resolves.toBeUndefined();
      expect(bcrypt.compare).toHaveBeenCalledWith(
        "right-pw",
        "hashed-password",
      );
    });

    it("refuses a wrong password with the change-password error", async () => {
      userRepo.findOne.mockResolvedValue(mockUser);
      (bcrypt.compare as jest.Mock).mockResolvedValueOnce(false);

      await expect(
        service.verifyCurrentPassword("user-1", "wrong"),
      ).rejects.toMatchObject({
        errorCode: "VALIDATION_ERROR",
        error:
          "Validation error for currentPassword: Current password is incorrect",
      });
    });

    it("answers PASSWORD_NOT_SET and USER_NOT_FOUND", async () => {
      userRepo.findOne.mockResolvedValueOnce({
        ...mockUser,
        password_set: false,
      });
      await expect(
        service.verifyCurrentPassword("user-1", "x"),
      ).rejects.toMatchObject({ errorCode: "PASSWORD_NOT_SET" });

      userRepo.findOne.mockResolvedValueOnce(null);
      await expect(
        service.verifyCurrentPassword("user-1", "x"),
      ).rejects.toMatchObject({ errorCode: "USER_NOT_FOUND" });
    });
  });

  describe("signInMethodsOf", () => {
    it.each([
      [
        { google_sub: "sub-1", password_set: false },
        { googleLinked: true, hasPassword: false },
      ],
      [
        { google_sub: null, password_set: true },
        { googleLinked: false, hasPassword: true },
      ],
      [null, { googleLinked: false, hasPassword: true }],
    ])("reads %p as %p", async (row, expected) => {
      userRepo.findOne.mockResolvedValue(row && { id: "user-1", ...row });

      await expect(service.signInMethodsOf("user-1")).resolves.toEqual(
        expected,
      );
      expect(userRepo.findOne).toHaveBeenCalledWith({
        where: { id: "user-1" },
        select: { id: true, google_sub: true, password_set: true },
      });
    });
  });

  describe("issueSession", () => {
    it("signs with the given version and stores a refresh token in a new family", async () => {
      const result = await service.issueSession(
        { id: "user-1", email: "test@test.com" },
        5,
      );

      expect(jwtService.sign).toHaveBeenCalledWith({
        sub: "user-1",
        email: "test@test.com",
        tv: 5,
      });
      expect(result.user).toEqual({ id: "user-1", email: "test@test.com" });
      expect(tokenStore.insert).toHaveBeenCalledWith(
        expect.objectContaining({
          user_id: "user-1",
          family_id: expect.any(String),
        }),
      );
    });
  });
});
