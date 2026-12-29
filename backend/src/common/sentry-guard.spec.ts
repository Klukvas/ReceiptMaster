import { readFileSync } from "node:fs";
import { errorFingerprint as frontend } from "../../../frontend/src/lib/sentry-guard";
import { createReportGuard, errorFingerprint } from "./sentry-guard";

const fixture = (column: number) => ({
  name: "Error",
  message: "boom",
  stack: "    at save (/app/orders/index.js:1:" + column + ")",
});

it("keeps the independently deployed guard sources identical", () => {
  const source = (path: string) => readFileSync(require.resolve(path), "utf8");
  expect(source("./sentry-guard")).toBe(
    source("../../../frontend/src/lib/sentry-guard"),
  );
});

describe.each([
  ["backend", errorFingerprint],
  ["frontend", frontend],
] as const)("%s fingerprint", (_side, fingerprint) => {
  it.each([
    ["42.5", "73"],
    ["https://a.test/12?q=x", "ftp://b.test/other"],
    ["a+b@example.test", "other@domain.com"],
    [
      "01234567-89ab-cdef-0123-456789abcdef",
      "abcdef10-abcd-1234-1234-0123456789ab",
    ],
    ["0xdeadbeef", "abcdef012345"],
    ["abcxyz1234567890", "1234567890uvwxyz"],
    ["a   b", "a b"],
  ])("normalizes %s", (left, right) => {
    expect(fingerprint({ message: "failed " + left })).toBe(
      fingerprint({ message: "failed " + right }),
    );
  });

  it("keeps the name, parent, file and source position across stack formats", () => {
    const frame = (stack: string) => fingerprint({ stack });
    const expected = frame("    at fn (/dist/assets/index-A1b2.js:1:23456)");
    for (const stack of [
      "Error: file.js:77:88\n    at a (https://site/assets/index-A1b2.js?v=1#x:1:23456)",
      "b@https://site/assets/index-A1b2.js#x:1:23456",
      "@https://site/assets/index-A1b2.js:1:23456",
      "    at /dist/assets/index-A1b2.js:1:23456",
    ]) {
      expect(frame(stack)).toBe(expected);
    }
    for (const path of [
      "other/index-A1b2.js:1:23456",
      "assets/other.js:1:23456",
      "assets/index-A1b2.js:2:23456",
      "assets/index-A1b2.js:1:23457",
    ]) {
      expect(frame("    at /dist/" + path)).not.toBe(expected);
    }
    expect(fingerprint(fixture(1))).not.toBe(
      fingerprint({ ...fixture(1), name: "TypeError" }),
    );
    const five = "    at /a/b.js:1:2\n".repeat(5);
    expect(frame(five + fixture(1).stack)).toBe(frame(five + fixture(2).stack));
  });

  it.each([
    ["@scope/RequestError", "failed 1:2:3"],
    ["@scope1/RequestError", "failed:2:3"],
    ["RequestError1@example.test", "failed:1:2"],
    ["Error", "contact user1@example.test:1:2"],
    ["Error", "failed\nx@y:1:2"],
    ["Error", "failed\nf@https://site/app.js:1:2\n    at /tmp/a.js:1:2"],
  ])("excludes the entire %s: %s header", (name, message) => {
    const site = fixture(7).stack;
    const report = (name: string, message: string) =>
      fingerprint({ name, message, stack: `${name}: ${message}\n${site}` });
    const expected = fingerprint({ name, message, stack: site });
    expect(report(name, message)).toBe(expected);
    const changed = report(name.replace("1", "9"), message.replace(/1/g, "9"));
    expect(changed).toBe(expected);
    expect(expected).not.toBe(fingerprint({ name, message }));
  });

  it("ignores queries and fragments containing parentheses", () => {
    const frame = (stack: string) => fingerprint({ stack });
    const expected = frame("at /dist/assets/app.js:1:42");
    for (const suffix of ["?value=(1)", "?value=(150)", "#(2)/x:3:4"]) {
      const url = "https://site/assets/app.js" + suffix;
      for (const stack of [
        "at fn (" + url + ":1:42)",
        "at " + url + ":1:42",
        "at async " + url + ":1:42",
        "at async fn (" + url + ":1:42)",
        "fn@" + url + ":1:42",
      ]) {
        expect(frame(stack)).toBe(expected);
      }
      expect(frame("at fn (" + url + ":1:43)")).not.toBe(expected);
    }
  });

  it("keeps the eval caller and anonymous position without its query", () => {
    const site = (suffix: string, column: number, caller = 2) =>
      fingerprint({
        stack: `at eval (eval at fn (/app/a.js${suffix}:1:${caller}), <anonymous>:3:${column})`,
      });
    expect(site("?value=(1)", 4)).toBe(site("#(150)", 4));
    expect(site("", 4)).not.toBe(site("", 5));
    expect(site("", 4)).not.toBe(site("", 4, 9));
  });

  it("handles primitives, non-string fields and throwing getters", () => {
    const hostile = {
      get message() {
        throw new Error();
      },
    };
    const value = {
      toString() {
        throw new Error();
      },
    };
    expect(fingerprint(hostile)).toBe(0);
    expect(fingerprint({ name: value, message: value, stack: value })).toBe(
      fingerprint({}),
    );
    expect(fingerprint(null)).not.toBe(fingerprint({}));
    expect(fingerprint("unknown")).not.toBe(fingerprint("other"));
    expect(fingerprint("unknown 1")).toBe(fingerprint("unknown 2"));
    expect(fingerprint(1)).toBe(fingerprint(2));
  });
});

describe("report guard", () => {
  const options = {
    dedupeMs: 300_000,
    cap: 100,
    capWindowMs: 3_600_000,
    onCapped: jest.fn(),
  };
  beforeEach(() => {
    jest.useFakeTimers();
    options.onCapped.mockClear();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("does not extend the five minutes on suppressed hits", () => {
    const guard = createReportGuard(options);
    expect(guard(fixture(1))).toBe(true);
    expect(guard(fixture(2))).toBe(true);
    jest.advanceTimersByTime(299_000);
    expect(guard(fixture(1))).toBe(false);
    jest.advanceTimersByTime(1000);
    expect(guard(fixture(1))).toBe(true);
  });

  it("admits one of a thousand fresh errors per normalized message", () => {
    const guard = createReportGuard(options);
    for (let i = 0; i < 1000; i++) {
      expect(guard(new Error("boom"))).toBe(i === 0);
      expect(guard(new Error("failed " + i))).toBe(i === 0);
    }
  });

  it("admits 10,000 distinct sites across successive rolling hours", () => {
    const guard = createReportGuard(options);
    let admitted = 0;
    for (let i = 0; i < 10_000; i++) {
      if (guard(fixture(i))) admitted++;
      jest.advanceTimersByTime(36_000);
    }
    expect(admitted).toBe(10_000);
    expect(options.onCapped).not.toHaveBeenCalled();
  });

  it("stores only the count, rereads it and stops across reloads", () => {
    let stored: string | null = null;
    const save = jest.fn((count: number) => {
      stored = String(count);
    });
    const tab = () =>
      createReportGuard({
        ...options,
        cap: 20,
        capWindowMs: Infinity,
        load: () => stored,
        save,
      });
    const guard = tab();
    const raw = "Bearer secret-token customer@example.test";
    expect(guard({ name: raw, message: raw, stack: raw })).toBe(true);
    expect(save.mock.calls).toEqual([[1]]);
    stored = "19";
    expect(guard(fixture(1))).toBe(true);
    expect(stored).toBe("20");
    expect(guard(fixture(2))).toBe(false);
    expect(guard(fixture(3))).toBe(false);
    expect(tab()(fixture(4))).toBe(false);
    expect(options.onCapped.mock.calls).toEqual([[], []]);
    expect(save.mock.calls).toEqual([[1], [20]]);
  });

  it.each(["", " ", "-1", "1.5", "NaN", "1e1", "bad"])(
    "rejects invalid count %p",
    (value) => {
      const save = jest.fn();
      const guard = createReportGuard({ ...options, load: () => value, save });
      expect(guard("boom")).toBe(false);
      expect(save).not.toHaveBeenCalled();
      expect(options.onCapped).toHaveBeenCalledTimes(1);
    },
  );

  it("fails closed on read or write failure and warns once per page", () => {
    const fail = () => {
      throw new Error("secret-token");
    };
    const load = jest.fn(() => null).mockImplementationOnce(fail);
    const guard = createReportGuard({ ...options, load, save: fail });
    expect(guard("boom")).toBe(false);
    expect(guard("boom")).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    expect(options.onCapped.mock.calls).toEqual([[]]);
  });
});
