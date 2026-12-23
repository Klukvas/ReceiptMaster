import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as bcrypt from "bcrypt";
import { Repository } from "typeorm";
import { AuditLogService } from "../../common/services/audit-log.service";
import { User } from "./entities/user.entity";
import {
  InMemoryResetStore,
  RESET_PASSWORD_HASH,
  RESET_TEST_SECRET,
  RESET_USER_EMAIL,
  RESET_USER_ID,
  capturingSender,
  flushDetached,
  tokenFromResetEmail,
  type CapturingSender,
} from "./password-reset.fixtures";
import { ResetRateLimitKeys } from "./password-reset-rate-limit";
import {
  PASSWORD_RESET_AUDIT_ACTION,
  PasswordResetService,
} from "./password-reset.service";
import {
  accountFingerprint,
  hashResetToken,
  newResetToken,
} from "./password-reset-token";
import { UsersService } from "./users.service";

jest.mock("bcrypt");

const NEW_PASSWORD = "brand-new-password-1";
const NEW_HASH = "$2b$10$newHashNewHashNewHashNewHashNewHashNewHashNewHashNe";
const CLIENT_IP = "203.0.113.7";
const ORIGIN = {
  ipAddress: CLIENT_IP,
  userAgent: "jest",
  requestId: "req-1",
};
const rateKeys = new ResetRateLimitKeys(RESET_TEST_SECRET);
const counterKey = (scope: string, id: string) => `${scope}:${id}`;

type Account = Pick<User, "id" | "email" | "password" | "isActive">;

const activeAccount = (overrides: Partial<Account> = {}): Account => ({
  id: RESET_USER_ID,
  email: RESET_USER_EMAIL,
  password: RESET_PASSWORD_HASH,
  isActive: true,
  ...overrides,
});

/** A mocked UpdateQueryBuilder chain for bumpTokenVersion. */
const bumpBuilder = (tokenVersion: number | null) => ({
  update: jest.fn().mockReturnThis(),
  set: jest.fn().mockReturnThis(),
  where: jest.fn().mockReturnThis(),
  returning: jest.fn().mockReturnThis(),
  execute: jest.fn().mockResolvedValue({
    raw: tokenVersion === null ? [] : [{ token_version: tokenVersion }],
  }),
});

describe("PasswordResetService", () => {
  let store: InMemoryResetStore;
  let sender: CapturingSender;
  let lookup: jest.Mock;
  let lockedRow: jest.Mock;
  let txManager: {
    findOne: jest.Mock;
    update: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let usersService: { revokeAllUserTokens: jest.Mock };
  let auditLog: { log: jest.Mock };
  let service: PasswordResetService;
  let logLines: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    store = new InMemoryResetStore();
    sender = capturingSender();
    lookup = jest.fn().mockResolvedValue(activeAccount());
    lockedRow = jest.fn().mockResolvedValue(activeAccount());
    txManager = {
      findOne: lockedRow,
      update: jest.fn(),
      createQueryBuilder: jest.fn(() => bumpBuilder(4)),
    };
    const users = {
      findOne: lookup,
      manager: { transaction: jest.fn((work) => work(txManager)) },
    };
    usersService = { revokeAllUserTokens: jest.fn() };
    auditLog = { log: jest.fn().mockResolvedValue(undefined) };
    const settings: Record<string, string> = {
      FRONTEND_URL: "https://app.example.test/",
      JWT_SECRET: RESET_TEST_SECRET,
    };
    const config = { get: (key: string) => settings[key] };
    (bcrypt.hash as jest.Mock).mockResolvedValue(NEW_HASH);

    logLines = [];
    const capture = (...args: unknown[]) => {
      logLines.push(args.map(String).join(" "));
    };
    jest.spyOn(Logger.prototype, "log").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "error").mockImplementation(capture);
    jest.spyOn(Logger.prototype, "debug").mockImplementation(capture);

    service = new PasswordResetService(
      users as unknown as Repository<User>,
      store.asStore(),
      usersService as unknown as UsersService,
      auditLog as unknown as AuditLogService,
      config as unknown as ConfigService,
      sender,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  /** A reset request, then the detached part (store, render, send) run to its end. */
  const request = async (email = RESET_USER_EMAIL, clientIp = CLIENT_IP) => {
    await service.requestReset({ email, locale: "uk", clientIp });
    await flushDetached();
  };

  /** Issues a link through the real request path and returns its token. */
  const issueLink = async (): Promise<string> => {
    await request();
    return tokenFromResetEmail(sender.sent[sender.sent.length - 1]);
  };

  const confirm = (token: string) =>
    service.confirmReset({ token, password: NEW_PASSWORD }, ORIGIN);

  describe("requestReset", () => {
    it("stores only the token hash, bound to the account, and emails the link", async () => {
      await request();

      expect(sender.sent).toHaveLength(1);
      const [message] = sender.sent;
      const token = tokenFromResetEmail(message);
      expect(message).toMatchObject({
        kind: "password_reset",
        locale: "uk",
        to: { email: RESET_USER_EMAIL, userId: RESET_USER_ID },
        idempotencyKey: `password_reset:${hashResetToken(token).slice(0, 16)}`,
      });
      expect(message.text).toContain(
        `https://app.example.test/reset-password#token=${token}`,
      );
      expect([...store.records.entries()]).toEqual([
        [
          hashResetToken(token),
          {
            userId: RESET_USER_ID,
            fp: accountFingerprint(RESET_PASSWORD_HASH, RESET_USER_EMAIL),
          },
        ],
      ]);
    });

    it("falls back to English for a missing locale", async () => {
      await service.requestReset({
        email: RESET_USER_EMAIL,
        clientIp: CLIENT_IP,
      });
      await flushDetached();

      expect(sender.sent[0].locale).toBe("en");
    });

    it.each([
      ["an unknown address", null],
      ["an inactive account", activeAccount({ isActive: false })],
    ])("for %s stores and sends nothing", async (_label, account) => {
      lookup.mockResolvedValueOnce(account);

      await expect(request()).resolves.toBeUndefined();

      expect(store.records.size).toBe(0);
      expect(sender.sent).toHaveLength(0);
    });

    it("while email is dormant stores no link and touches nothing", async () => {
      sender.enabled = false;

      await expect(request()).resolves.toBeUndefined();

      expect(store.records.size).toBe(0);
      expect(store.counters.size).toBe(0);
      expect(lookup).not.toHaveBeenCalled();
    });

    it("lets 3 requests per address an hour through, then silently does nothing", async () => {
      for (let i = 0; i < 5; i++) await request();

      expect(sender.sent).toHaveLength(3);
      expect(store.records.size).toBe(3);
      expect(
        store.counters.get(
          counterKey("email:1h", rateKeys.forEmail(RESET_USER_EMAIL)),
        ),
      ).toBe(5);
      // Looked up over the limit too, so the response time does not reveal the counter state.
      expect(lookup).toHaveBeenCalledTimes(5);
    });

    it("stops at 5 requests per address a day, even inside a fresh hour", async () => {
      const emailKey = rateKeys.forEmail(RESET_USER_EMAIL);
      store.counters.set(counterKey("email:24h", emailKey), 5);

      await request();

      expect(store.counters.get(counterKey("email:1h", emailKey))).toBe(1);
      expect(sender.sent).toHaveLength(0);
      expect(lookup).toHaveBeenCalledTimes(1);
      expect(logLines.join("\n")).toContain(
        "password_reset.request.rate_limited limits=perEmailDaily",
      );
    });

    it("stops at 20 requests per client IP a day, whatever the address", async () => {
      for (let i = 0; i < 20; i++) await request(`person${i}@customer.example`);
      expect(lookup).toHaveBeenCalledTimes(20);

      await request();
      await request(RESET_USER_EMAIL, "198.51.100.9");

      expect(lookup).toHaveBeenCalledTimes(22);
      expect(sender.sent).toHaveLength(21);
      expect(logLines.join("\n")).toContain(
        "password_reset.request.rate_limited limits=perIpDaily",
      );
    });

    it("without a client IP applies only the per-address limits", async () => {
      await service.requestReset({ email: RESET_USER_EMAIL, clientIp: null });
      await flushDetached();

      expect(store.counters.size).toBe(2);
      expect(sender.sent).toHaveLength(1);
    });

    it("keys every counter by an HMAC, never the raw address or IP", async () => {
      await request();

      const keys = [...store.counters.keys()].join(" ");
      expect(store.counters.size).toBe(3);
      expect(keys).not.toContain(RESET_USER_EMAIL);
      expect(keys).not.toContain("jane");
      expect(keys).not.toContain(CLIENT_IP);
      expect(keys).toContain(counterKey("ip:24h", rateKeys.forIp(CLIENT_IP)));
    });

    it("counts per address, whatever its casing, and whether or not it has an account", async () => {
      lookup.mockResolvedValue(null);
      for (let i = 0; i < 3; i++) await request("Nobody@Example.com");
      for (let i = 0; i < 3; i++) await request("nobody@example.com");

      expect(
        store.counters.get(
          counterKey("email:1h", rateKeys.forEmail("nobody@example.com")),
        ),
      ).toBe(6);
    });

    it("keeps several links valid at once", async () => {
      await request();
      await request();

      expect(store.records.size).toBe(2);
    });

    it("resolves and logs when Redis is down, sending nothing", async () => {
      store.down = true;

      await expect(request()).resolves.toBeUndefined();

      expect(sender.sent).toHaveLength(0);
      expect(logLines.join("\n")).toContain("password_reset.request.failed");
    });

    it("resolves when the account lookup fails, logging the error name only", async () => {
      lookup.mockRejectedValueOnce(
        new Error(`invalid input near ${RESET_USER_EMAIL}`),
      );

      await expect(request()).resolves.toBeUndefined();

      expect(logLines.join("\n")).toContain(
        "password_reset.request.failed Error",
      );
      expect(logLines.join("\n")).not.toContain(RESET_USER_EMAIL);
    });

    it("does not wait for the provider", async () => {
      jest.spyOn(sender, "send").mockReturnValue(new Promise(() => undefined));

      await expect(request()).resolves.toBeUndefined();
      expect(sender.send).toHaveBeenCalledTimes(1);
    });

    it("answers before the link is stored, so a known account takes no longer than an unknown one", async () => {
      const save = jest
        .spyOn(store, "save")
        .mockReturnValue(new Promise(() => undefined));

      await expect(
        service.requestReset({ email: RESET_USER_EMAIL, clientIp: CLIENT_IP }),
      ).resolves.toBeUndefined();
      await flushDetached();

      expect(save).toHaveBeenCalledTimes(1);
      expect(sender.sent).toHaveLength(0);
    });

    it("logs a failure to store the link after the response, never rejecting", async () => {
      jest
        .spyOn(store, "save")
        .mockRejectedValue(new Error("Command timed out"));

      await expect(request()).resolves.toBeUndefined();

      expect(sender.sent).toHaveLength(0);
      expect(logLines.join("\n")).toContain(
        `password_reset.email.failed user=${RESET_USER_ID} Error`,
      );
    });

    it("swallows a provider failure after the response", async () => {
      jest.spyOn(sender, "send").mockRejectedValue(new Error("provider down"));

      await expect(request()).resolves.toBeUndefined();

      expect(logLines.join("\n")).toContain(
        `password_reset.email.failed user=${RESET_USER_ID} Error`,
      );
    });
  });

  describe("confirmReset", () => {
    it("sets the password and ends every session in one transaction, users row locked first", async () => {
      const token = await issueLink();

      await expect(confirm(token)).resolves.toBeUndefined();

      expect(bcrypt.hash).toHaveBeenCalledWith(NEW_PASSWORD, 10);
      expect(lockedRow).toHaveBeenCalledWith(
        User,
        expect.objectContaining({
          where: { id: RESET_USER_ID },
          lock: { mode: "for_no_key_update" },
        }),
      );
      // A Google-only account gets a password of its own here: password_set flips to true.
      expect(txManager.update).toHaveBeenCalledWith(User, RESET_USER_ID, {
        password: NEW_HASH,
        password_set: true,
      });
      expect(txManager.createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(usersService.revokeAllUserTokens).toHaveBeenCalledWith(
        RESET_USER_ID,
        txManager,
      );
      expect(
        lockedRow.mock.invocationCallOrder[0] <
          txManager.update.mock.invocationCallOrder[0] &&
          txManager.update.mock.invocationCallOrder[0] <
            usersService.revokeAllUserTokens.mock.invocationCallOrder[0],
      ).toBe(true);
    });

    it("writes an explicit PASSWORD_RESET audit event with the user id", async () => {
      const token = await issueLink();

      await confirm(token);

      expect(auditLog.log).toHaveBeenCalledWith({
        userId: RESET_USER_ID,
        action: PASSWORD_RESET_AUDIT_ACTION,
        entityType: "user",
        entityId: RESET_USER_ID,
        ...ORIGIN,
      });
      expect(JSON.stringify(auditLog.log.mock.calls)).not.toContain(token);
    });

    it("works once: the same link a second time is invalid", async () => {
      const token = await issueLink();
      await confirm(token);

      await expect(confirm(token)).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "PASSWORD_RESET_TOKEN_INVALID",
      });
    });

    it("lets exactly one of two concurrent confirms through", async () => {
      const token = await issueLink();

      const outcomes = await Promise.allSettled([
        confirm(token),
        confirm(token),
      ]);

      expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(txManager.update).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["an unknown token", newResetToken()],
      ["a malformed token", "not-a-token"],
    ])("refuses %s without touching the account", async (_label, token) => {
      await expect(confirm(token)).rejects.toMatchObject({
        errorCode: "PASSWORD_RESET_TOKEN_INVALID",
      });
      expect(bcrypt.hash).not.toHaveBeenCalled();
      expect(txManager.update).not.toHaveBeenCalled();
    });

    it.each([
      ["the password changed since", activeAccount({ password: NEW_HASH })],
      [
        "the email changed since",
        activeAccount({ email: "someone.else@customer.example" }),
      ],
      ["the account was deactivated", activeAccount({ isActive: false })],
      ["the account was deleted", null],
    ])("refuses the link when %s", async (_label, current) => {
      const token = await issueLink();
      lockedRow.mockResolvedValueOnce(current);

      await expect(confirm(token)).rejects.toMatchObject({
        statusCode: 400,
        errorCode: "PASSWORD_RESET_TOKEN_INVALID",
      });
      expect(txManager.update).not.toHaveBeenCalled();
      expect(usersService.revokeAllUserTokens).not.toHaveBeenCalled();
      expect(auditLog.log).not.toHaveBeenCalled();
    });

    it("keeps a link working after a case-only email change", async () => {
      const token = await issueLink();
      lockedRow.mockResolvedValueOnce(
        activeAccount({ email: RESET_USER_EMAIL.toUpperCase() }),
      );

      await expect(confirm(token)).resolves.toBeUndefined();
    });

    it("kills every other live link: they still name the old password", async () => {
      const first = await issueLink();
      const second = await issueLink();
      await confirm(second);
      lockedRow.mockResolvedValueOnce(activeAccount({ password: NEW_HASH }));

      await expect(confirm(first)).rejects.toMatchObject({
        errorCode: "PASSWORD_RESET_TOKEN_INVALID",
      });
    });

    it("fails closed with 503 when the store is down", async () => {
      const token = await issueLink();
      store.down = true;

      await expect(confirm(token)).rejects.toMatchObject({
        statusCode: 503,
        errorCode: "PASSWORD_RESET_UNAVAILABLE",
      });
      expect(txManager.update).not.toHaveBeenCalled();
    });
  });

  it("never logs the token, the link or the address", async () => {
    jest.spyOn(sender, "send").mockImplementationOnce(async (message) => {
      sender.sent.push(message);
      throw new Error("provider down");
    });
    await request();
    const token = tokenFromResetEmail(sender.sent[0]);
    await confirm(token);
    await confirm(token).catch(() => undefined);
    store.down = true;
    await request();
    await confirm(token).catch(() => undefined);

    const logged = logLines.join("\n");
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(hashResetToken(token));
    expect(logged).not.toContain("reset-password");
    expect(logged).not.toContain(RESET_USER_EMAIL);
    expect(logged).not.toContain(NEW_PASSWORD);
    expect(logged).toContain("password_reset.completed");
  });
});
