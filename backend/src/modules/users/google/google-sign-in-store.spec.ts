import { sha256Hex } from "./google-oauth-client";
import {
  CODE_TTL_SECONDS,
  GoogleSignInStore,
  GoogleSignInStoreError,
  STATE_TTL_SECONDS,
  type GoogleCodeRecord,
  type GoogleStateRecord,
} from "./google-sign-in-store";

const STATE = "s".repeat(43);
const CODE = "c".repeat(43);

const stateRecord: GoogleStateRecord = {
  bindingHash: sha256Hex("binding"),
  intent: "login",
  userId: null,
  locale: "uk",
  codeVerifier: "v".repeat(43),
  nonce: "n".repeat(43),
};

const codeRecord: GoogleCodeRecord = {
  bindingHash: sha256Hex("binding-2"),
  intent: "link",
  userId: "7b4f8c1e-3c1a-4d55-9d7e-2f0f4f7b9a11",
  locale: null,
  sub: "sub-1",
  email: "person@example.com",
  emailVerified: true,
};

/** A Redis double with real GETDEL semantics: a value is gone after its first read. */
const fakeRedis = () => {
  const values = new Map<string, string>();
  return {
    values,
    set: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
      return "OK";
    }),
    getdel: jest.fn(async (key: string) => {
      const value = values.get(key) ?? null;
      values.delete(key);
      return value;
    }),
  };
};

describe("GoogleSignInStore", () => {
  let redis: ReturnType<typeof fakeRedis>;
  let store: GoogleSignInStore;

  beforeEach(() => {
    redis = fakeRedis();
    store = new GoogleSignInStore(redis as never);
  });

  it("keeps a state for 10 minutes under the hash of its value, never the value", async () => {
    await store.saveState(STATE, stateRecord);

    expect(redis.set).toHaveBeenCalledWith(
      `gsignin:s:${sha256Hex(STATE)}`,
      JSON.stringify(stateRecord),
      "EX",
      STATE_TTL_SECONDS,
    );
    expect(STATE_TTL_SECONDS).toBe(600);
    expect([...redis.values.keys()].join()).not.toContain(STATE);
  });

  it("keeps a one-time code for 60 seconds", async () => {
    await store.saveCode(CODE, codeRecord);

    expect(redis.set).toHaveBeenCalledWith(
      `gsignin:c:${sha256Hex(CODE)}`,
      JSON.stringify(codeRecord),
      "EX",
      CODE_TTL_SECONDS,
    );
    expect(CODE_TTL_SECONDS).toBe(60);
  });

  it("hands a state out once: the read deletes it (GETDEL)", async () => {
    await store.saveState(STATE, stateRecord);

    await expect(store.takeState(STATE)).resolves.toEqual(stateRecord);
    await expect(store.takeState(STATE)).resolves.toBeNull();
    expect(redis.getdel).toHaveBeenCalledTimes(2);
  });

  it("hands a code out once", async () => {
    await store.saveCode(CODE, codeRecord);

    await expect(store.takeCode(CODE)).resolves.toEqual(codeRecord);
    await expect(store.takeCode(CODE)).resolves.toBeNull();
  });

  it("keeps states and codes apart", async () => {
    await store.saveState(STATE, stateRecord);

    await expect(store.takeCode(STATE)).resolves.toBeNull();
    await expect(store.takeState(STATE)).resolves.toEqual(stateRecord);
  });

  it.each([
    ["not JSON", "{"],
    ["another shape", JSON.stringify({ intent: "login" })],
    ["an unknown intent", JSON.stringify({ ...stateRecord, intent: "admin" })],
    [
      "a bad binding hash",
      JSON.stringify({ ...stateRecord, bindingHash: "x" }),
    ],
  ])(
    "treats a stored value that is %s as no state, and still deletes it",
    async (_label, raw) => {
      redis.values.set(`gsignin:s:${sha256Hex(STATE)}`, raw);

      await expect(store.takeState(STATE)).resolves.toBeNull();
      expect(redis.values.size).toBe(0);
    },
  );

  it("wraps Redis failures without the key or value", async () => {
    redis.set.mockRejectedValueOnce(new Error(`timeout ${STATE}`));
    redis.getdel.mockRejectedValueOnce(new TypeError("closed"));

    const saveError = await store
      .saveState(STATE, stateRecord)
      .catch((error) => error);
    const takeError = await store.takeCode(CODE).catch((error) => error);

    expect(saveError).toBeInstanceOf(GoogleSignInStoreError);
    expect(saveError.message).toBe("save failed: Error");
    expect(takeError.message).toBe("take failed: TypeError");
  });
});
