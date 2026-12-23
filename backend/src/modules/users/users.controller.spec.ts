import { UsersController } from "./users.controller";
import { UsersService } from "./users.service";
import { WelcomeEmailService } from "./welcome-email.service";

describe("UsersController", () => {
  let controller: UsersController;
  let usersService: jest.Mocked<UsersService>;
  let welcomeEmails: { sendDetached: jest.Mock };

  const mockAuthResponse = {
    access_token: "jwt-token",
    refresh_token: "refresh-token",
    user: { id: "user-1", email: "test@test.com" },
  };

  beforeEach(() => {
    usersService = {
      register: jest.fn().mockResolvedValue(mockAuthResponse),
      login: jest.fn().mockResolvedValue(mockAuthResponse),
      refreshToken: jest.fn().mockResolvedValue(mockAuthResponse),
      revokeRefreshToken: jest.fn().mockResolvedValue(undefined),
      updateProfile: jest.fn(),
      changePassword: jest.fn().mockResolvedValue(mockAuthResponse),
      signInMethodsOf: jest
        .fn()
        .mockResolvedValue({ googleLinked: false, hasPassword: true }),
    } as any;

    welcomeEmails = { sendDetached: jest.fn() };

    controller = new UsersController(
      usersService,
      welcomeEmails as unknown as WelcomeEmailService,
    );
  });

  describe("register", () => {
    it("should call usersService.register and return auth response", async () => {
      const dto = { email: "new@test.com", password: "Password123!" };

      const result = await controller.register(dto);

      expect(usersService.register).toHaveBeenCalledWith(dto);
      expect(result).toEqual(mockAuthResponse);
    });

    it("sends the welcome email once, after the account is created, in the asked language", async () => {
      const dto = {
        email: "new@test.com",
        password: "Password123!",
        locale: "uk" as const,
      };

      await controller.register(dto);

      expect(welcomeEmails.sendDetached).toHaveBeenCalledTimes(1);
      expect(welcomeEmails.sendDetached).toHaveBeenCalledWith(
        mockAuthResponse.user,
        "uk",
      );
      expect(usersService.register.mock.invocationCallOrder[0]).toBeLessThan(
        welcomeEmails.sendDetached.mock.invocationCallOrder[0],
      );
    });

    it("sends no welcome email when registration fails", async () => {
      usersService.register.mockRejectedValueOnce(new Error("conflict"));

      await expect(
        controller.register({ email: "dup@test.com", password: "Password1" }),
      ).rejects.toThrow("conflict");

      expect(welcomeEmails.sendDetached).not.toHaveBeenCalled();
    });
  });

  describe("login", () => {
    it("should call usersService.login and return auth response", async () => {
      const dto = { email: "test@test.com", password: "pw" };

      const result = await controller.login(dto);

      expect(usersService.login).toHaveBeenCalledWith(dto);
      expect(result).toEqual(mockAuthResponse);
    });
  });

  describe("refresh", () => {
    it("should call usersService.refreshToken", async () => {
      const result = await controller.refresh({ refresh_token: "old-token" });

      expect(usersService.refreshToken).toHaveBeenCalledWith("old-token");
      expect(result).toEqual(mockAuthResponse);
    });
  });

  describe("logout", () => {
    it("should revoke refresh token and return success message", async () => {
      const result = await controller.logout({ refresh_token: "token" }, {
        user: { id: "user-1" },
      } as any);

      expect(usersService.revokeRefreshToken).toHaveBeenCalledWith(
        "token",
        "user-1",
      );
      expect(result).toEqual({ message: "Logged out successfully" });
    });
  });

  describe("getProfile", () => {
    it("should return user without password", async () => {
      const req = {
        user: {
          id: "user-1",
          email: "test@test.com",
          password: "hashed",
          isActive: true,
        },
      };

      const result = await controller.getProfile(req);

      expect(result).not.toHaveProperty("password");
      expect(result).toHaveProperty("email", "test@test.com");
    });

    it("adds googleLinked and hasPassword, and never exposes google_sub or password_set", async () => {
      usersService.signInMethodsOf.mockResolvedValueOnce({
        googleLinked: true,
        hasPassword: false,
      });
      const req = {
        user: {
          id: "user-1",
          email: "test@test.com",
          password: "hashed",
          isActive: true,
          // Not selected for req.user today; dropped anyway should that ever change.
          google_sub: "google-subject-1",
          password_set: false,
        },
      };

      const result = await controller.getProfile(req);

      expect(usersService.signInMethodsOf).toHaveBeenCalledWith("user-1");
      expect(result).toEqual({
        id: "user-1",
        email: "test@test.com",
        isActive: true,
        googleLinked: true,
        hasPassword: false,
      });
      expect(JSON.stringify(result)).not.toContain("google-subject-1");
    });
  });

  describe("updateProfile", () => {
    it("should call usersService.updateProfile", async () => {
      const updatedUser = {
        id: "user-1",
        email: "new@test.com",
        isActive: true,
      };
      usersService.updateProfile.mockResolvedValue(updatedUser as any);

      const req = { user: { id: "user-1" } };

      const _result = await controller.updateProfile(req, {
        email: "new@test.com",
      });

      expect(usersService.updateProfile).toHaveBeenCalledWith("user-1", {
        email: "new@test.com",
      });
    });
  });

  describe("changePassword", () => {
    it("returns the message plus the calling session's new token pair", async () => {
      const req = { user: { id: "user-1" } };
      const dto = {
        currentPassword: "old",
        newPassword: "new",
        confirmPassword: "new",
      };

      const result = await controller.changePassword(req, dto);

      expect(usersService.changePassword).toHaveBeenCalledWith("user-1", dto);
      expect(result).toEqual({
        message: "Password changed successfully",
        ...mockAuthResponse,
      });
    });
  });
});
