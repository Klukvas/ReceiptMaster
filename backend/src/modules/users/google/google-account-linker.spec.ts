import * as bcrypt from "bcrypt";
import { QueryFailedError } from "typeorm";
import { ApiErrorResponse } from "../../../common/errors/ApiError";
import { GOOGLE_SUB_INDEX, GoogleAccountLinker } from "./google-account-linker";
import type { GoogleIdentity } from "./google-id-token";

jest.mock("bcrypt");

const identity: GoogleIdentity = {
  sub: "google-sub-1",
  email: "Person@Example.com",
  emailVerified: true,
};

const account = {
  id: "user-1",
  email: "person@example.com",
  isActive: true,
  token_version: 4,
  google_sub: null as string | null,
};

const session = {
  access_token: "jwt",
  refresh_token: "refresh",
  user: { id: "user-1", email: "person@example.com" },
};

const uniqueViolation = (fields: Record<string, string>) =>
  new QueryFailedError(
    'INSERT INTO "users"',
    [],
    Object.assign(new Error("duplicate key"), { code: "23505", ...fields }),
  );

describe("GoogleAccountLinker", () => {
  let users: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let usersService: {
    issueSession: jest.Mock;
    signupAttributionColumns: jest.Mock;
  };
  let linker: GoogleAccountLinker;

  beforeEach(() => {
    users = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => ({ ...data })),
      save: jest.fn((data) => Promise.resolve({ id: "new-user", ...data })),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    usersService = {
      issueSession: jest.fn().mockResolvedValue(session),
      signupAttributionColumns: jest
        .fn()
        .mockReturnValue({ signup_ref: "partner" }),
    };
    (bcrypt.hash as jest.Mock).mockResolvedValue("random-hash");
    linker = new GoogleAccountLinker(users as never, usersService as never);
  });

  const expectApiError = async (
    promise: Promise<unknown>,
    errorCode: string,
  ) => {
    const error = (await promise.catch((caught) => caught)) as ApiErrorResponse;
    expect(error).toBeInstanceOf(ApiErrorResponse);
    expect(error.errorCode).toBe(errorCode);
  };

  describe("signIn", () => {
    const details = { attribution: { ref: "partner" }, locale: "uk" as const };

    it("signs in the account linked to the sub, with its current token version", async () => {
      users.findOne.mockResolvedValueOnce({
        ...account,
        google_sub: identity.sub,
      });

      const result = await linker.signIn(identity, details);

      expect(result).toEqual({ session, created: false });
      expect(users.findOne).toHaveBeenCalledWith({
        where: { google_sub: identity.sub },
        select: { id: true, email: true, isActive: true, token_version: true },
      });
      expect(usersService.issueSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: "user-1" }),
        4,
      );
      expect(users.save).not.toHaveBeenCalled();
    });

    it("signs in by sub even when Google no longer calls the email verified", async () => {
      users.findOne.mockResolvedValueOnce(account);

      await expect(
        linker.signIn({ ...identity, emailVerified: false }, details),
      ).resolves.toMatchObject({ created: false });
    });

    it("refuses an inactive linked account", async () => {
      users.findOne.mockResolvedValueOnce({ ...account, isActive: false });

      await expectApiError(
        linker.signIn(identity, details),
        "GOOGLE_SIGN_IN_FAILED",
      );
      expect(usersService.issueSession).not.toHaveBeenCalled();
    });

    it("refuses an unverified email before looking for an account with it", async () => {
      await expectApiError(
        linker.signIn({ ...identity, emailVerified: false }, details),
        "GOOGLE_EMAIL_UNVERIFIED",
      );
      expect(users.findOne).toHaveBeenCalledTimes(1);
      expect(users.save).not.toHaveBeenCalled();
    });

    it("answers 409 GOOGLE_ACCOUNT_EXISTS for an unlinked account with the email and links nothing", async () => {
      users.findOne
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "user-1" });

      const error = await linker
        .signIn(identity, details)
        .catch((caught) => caught);

      expect(error).toMatchObject({
        statusCode: 409,
        errorCode: "GOOGLE_ACCOUNT_EXISTS",
        details: { email: identity.email },
      });
      expect(users.save).not.toHaveBeenCalled();
      expect(users.update).not.toHaveBeenCalled();
      expect(usersService.issueSession).not.toHaveBeenCalled();
    });

    it("creates a Google-only account: random password hash, password_set false, sub, attribution", async () => {
      const result = await linker.signIn(identity, details);

      expect(result).toEqual({ session, created: true });
      const [[randomInput, rounds]] = (bcrypt.hash as jest.Mock).mock.calls;
      expect(randomInput).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(rounds).toBe(10);
      expect(users.save).toHaveBeenCalledWith({
        email: "person@example.com",
        password: "random-hash",
        password_set: false,
        google_sub: identity.sub,
        email_locale: "uk",
        signup_ref: "partner",
      });
      expect(usersService.signupAttributionColumns).toHaveBeenCalledWith({
        ref: "partner",
      });
      expect(usersService.issueSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: "new-user" }),
        0,
      );
    });

    it("never hashes the same random input twice", async () => {
      await linker.signIn(identity, details);
      await linker.signIn({ ...identity, sub: "other" }, details);

      const [[first], [second]] = (bcrypt.hash as jest.Mock).mock.calls;
      expect(first).not.toBe(second);
    });

    it("answers GOOGLE_ACCOUNT_EXISTS when a sign-up with the email wins the race", async () => {
      users.save.mockRejectedValueOnce(
        uniqueViolation({
          detail: "Key (email)=(person@example.com) already exists.",
        }),
      );

      const error = await linker
        .signIn(identity, details)
        .catch((caught) => caught);

      expect(error).toBeInstanceOf(ApiErrorResponse);
      expect(error.toJSON()).toMatchObject({
        errorCode: "GOOGLE_ACCOUNT_EXISTS",
        email: identity.email,
      });
    });

    it("answers GOOGLE_SIGN_IN_FAILED when a parallel sign-in created the same sub", async () => {
      users.save.mockRejectedValueOnce(
        uniqueViolation({ constraint: GOOGLE_SUB_INDEX }),
      );

      await expectApiError(
        linker.signIn(identity, details),
        "GOOGLE_SIGN_IN_FAILED",
      );
    });

    it("lets other save failures through", async () => {
      const failure = new Error("connection lost");
      users.save.mockRejectedValueOnce(failure);

      await expect(linker.signIn(identity, details)).rejects.toBe(failure);
    });
  });

  describe("link", () => {
    it("sets the sub on the signed-in account only while it has none", async () => {
      users.findOne.mockResolvedValueOnce(account).mockResolvedValueOnce(null);

      await expect(linker.link("user-1", identity)).resolves.toEqual({
        session,
        created: false,
      });
      const [[criteria, values]] = users.update.mock.calls;
      expect(criteria.id).toBe("user-1");
      expect(criteria.google_sub).toEqual(
        expect.objectContaining({ _type: "isNull" }),
      );
      expect(values).toEqual({ google_sub: identity.sub });
    });

    it("is a no-op success when the same Google account is already linked", async () => {
      users.findOne.mockResolvedValueOnce({
        ...account,
        google_sub: identity.sub,
      });

      await expect(linker.link("user-1", identity)).resolves.toMatchObject({
        created: false,
      });
      expect(users.update).not.toHaveBeenCalled();
    });

    it.each<[string, () => void, Partial<GoogleIdentity>, string]>([
      [
        "a missing account",
        () => users.findOne.mockResolvedValueOnce(null),
        {},
        "GOOGLE_SIGN_IN_FAILED",
      ],
      [
        "an inactive account",
        () =>
          users.findOne.mockResolvedValueOnce({ ...account, isActive: false }),
        {},
        "GOOGLE_SIGN_IN_FAILED",
      ],
      [
        "an unverified Google email",
        () => users.findOne.mockResolvedValueOnce(account),
        { emailVerified: false },
        "GOOGLE_EMAIL_UNVERIFIED",
      ],
      [
        "another email",
        () => users.findOne.mockResolvedValueOnce(account),
        { email: "someone.else@example.com" },
        "GOOGLE_EMAIL_MISMATCH",
      ],
      [
        "an account linked to another Google account",
        () =>
          users.findOne.mockResolvedValueOnce({
            ...account,
            google_sub: "other-sub",
          }),
        {},
        "GOOGLE_LINK_CONFLICT",
      ],
      [
        "a sub linked to another account",
        () =>
          users.findOne
            .mockResolvedValueOnce(account)
            .mockResolvedValueOnce({ id: "user-2" }),
        {},
        "GOOGLE_LINK_CONFLICT",
      ],
    ])("refuses %s", async (_label, arrange, override, errorCode) => {
      arrange();

      await expectApiError(
        linker.link("user-1", { ...identity, ...override }),
        errorCode,
      );
      expect(users.update).not.toHaveBeenCalled();
      expect(usersService.issueSession).not.toHaveBeenCalled();
    });

    it("answers GOOGLE_LINK_CONFLICT when a concurrent link wins", async () => {
      users.findOne.mockResolvedValueOnce(account).mockResolvedValueOnce(null);
      users.update.mockResolvedValueOnce({ affected: 0 });

      await expectApiError(
        linker.link("user-1", identity),
        "GOOGLE_LINK_CONFLICT",
      );
    });

    it("answers GOOGLE_LINK_CONFLICT when the unique index rejects the sub", async () => {
      users.findOne.mockResolvedValueOnce(account).mockResolvedValueOnce(null);
      users.update.mockRejectedValueOnce(
        uniqueViolation({ constraint: GOOGLE_SUB_INDEX }),
      );

      await expectApiError(
        linker.link("user-1", identity),
        "GOOGLE_LINK_CONFLICT",
      );
      expect(usersService.issueSession).not.toHaveBeenCalled();
    });
  });
});
