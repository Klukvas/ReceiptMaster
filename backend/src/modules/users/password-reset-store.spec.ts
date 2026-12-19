import Redis from "ioredis";
import {
  PasswordResetStore,
  PasswordResetStoreError,
  RESET_TOKEN_TTL_SECONDS,
} from "./password-reset-store";

const USER_ID = "7f1c3c52-3f0e-4d6e-9a59-2f3c1b9f0a11";
const TOKEN_HASH = "ab".repeat(32);
const record = { userId: USER_ID, fp: "0123456789abcdef" };

/** The few ioredis calls the store makes, each a jest mock. */
function fakeRedis() {
  const transaction = {
    set: jest.fn().mockReturnThis(),
    incr: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([
      [null, "OK"],
      [null, 1],
    ]),
  };
  const client = {
    set: jest.fn().mockResolvedValue("OK"),
    getdel: jest.fn().mockResolvedValue(null),
    multi: jest.fn().mockReturnValue(transaction),
    disconnect: jest.fn(),
  };
  return { client, transaction };
}

describe("PasswordResetStore", () => {
  let redis: ReturnType<typeof fakeRedis>;
  let store: PasswordResetStore;

  beforeEach(() => {
    redis = fakeRedis();
    store = new PasswordResetStore(redis.client as unknown as Redis);
  });

  describe("save", () => {
    it("stores the record under the token hash for 30 minutes", async () => {
      await store.save(TOKEN_HASH, record);

      expect(RESET_TOKEN_TTL_SECONDS).toBe(1800);
      expect(redis.client.set).toHaveBeenCalledWith(
        `pwreset:t:${TOKEN_HASH}`,
        JSON.stringify(record),
        "EX",
        1800,
      );
    });

    it("surfaces a Redis failure as PasswordResetStoreError", async () => {
      redis.client.set.mockRejectedValue(new Error("Command timed out"));

      await expect(store.save(TOKEN_HASH, record)).rejects.toThrow(
        PasswordResetStoreError,
      );
    });
  });

  describe("take", () => {
    it("reads and deletes in one GETDEL, so a link works once", async () => {
      redis.client.getdel.mockResolvedValueOnce(JSON.stringify(record));

      expect(await store.take(TOKEN_HASH)).toEqual(record);
      expect(redis.client.getdel).toHaveBeenCalledWith(
        `pwreset:t:${TOKEN_HASH}`,
      );
      expect(await store.take(TOKEN_HASH)).toBeNull();
    });

    it.each([
      ["not JSON", "{oops"],
      ["no fingerprint", JSON.stringify({ userId: USER_ID })],
      ["a non-uuid user", JSON.stringify({ ...record, userId: "1 OR 1=1" })],
      ["a malformed fingerprint", JSON.stringify({ ...record, fp: "XYZ" })],
    ])("treats a stored value with %s as no link", async (_label, raw) => {
      redis.client.getdel.mockResolvedValueOnce(raw);

      expect(await store.take(TOKEN_HASH)).toBeNull();
    });

    it("surfaces an outage instead of reporting the link as unknown", async () => {
      redis.client.getdel.mockRejectedValue(
        new Error(
          "Stream isn't writeable and enableOfflineQueue options is false",
        ),
      );

      await expect(store.take(TOKEN_HASH)).rejects.toThrow(
        PasswordResetStoreError,
      );
    });
  });

  describe("countRequests", () => {
    const counters = [
      { key: "email:1h:aa", windowSeconds: 3600 },
      { key: "ip:24h:bb", windowSeconds: 86400 },
    ];

    it("opens each window and increments it, all in one transaction", async () => {
      redis.transaction.exec.mockResolvedValueOnce([
        [null, null],
        [null, 4],
        [null, "OK"],
        [null, 1],
      ]);

      expect(await store.countRequests(counters)).toEqual([4, 1]);
      expect(redis.client.multi).toHaveBeenCalledTimes(1);
      expect(redis.transaction.set.mock.calls).toEqual([
        ["pwreset:rate:email:1h:aa", 0, "EX", 3600, "NX"],
        ["pwreset:rate:ip:24h:bb", 0, "EX", 86400, "NX"],
      ]);
      expect(redis.transaction.incr.mock.calls).toEqual([
        ["pwreset:rate:email:1h:aa"],
        ["pwreset:rate:ip:24h:bb"],
      ]);
    });

    it.each([
      ["an aborted transaction", null],
      [
        "a failed increment",
        [
          [null, "OK"],
          [null, 1],
          [null, "OK"],
          [new Error("WRONGTYPE"), null],
        ],
      ],
      ["a short reply", [[null, "OK"]]],
    ])("surfaces %s as PasswordResetStoreError", async (_label, replies) => {
      redis.transaction.exec.mockResolvedValueOnce(replies);

      await expect(store.countRequests(counters)).rejects.toThrow(
        PasswordResetStoreError,
      );
    });

    it("surfaces a connection failure as PasswordResetStoreError", async () => {
      redis.transaction.exec.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(store.countRequests(counters)).rejects.toThrow(
        PasswordResetStoreError,
      );
    });
  });

  it("closes its own connection on shutdown", () => {
    store.onModuleDestroy();

    expect(redis.client.disconnect).toHaveBeenCalledTimes(1);
  });
});
